// Wicked — in-memory contract harness.
//
// Runs the compiler's JavaScript output against the Compact runtime: no node,
// no indexer, no proof server, no proving keys. `npm run compile:fast`
// (--skip-zk) output is enough. Each `call` is its own transaction, built from
// the current public state, the current private state and the caller's coin
// public key.
//
// This is a local equivalent of the official `@midnightntwrk/mnkit-sim`, which
// the examples repo carries at 0.2.0-rc.2 but which is only published to npm
// as a 0.0.1 placeholder. Rather than depend on an unreleased package, Wicked
// vendors the harness.
//
// Why it matters more than it looks: a failing `assert` rejects locally, before
// proving and before anything is submitted, so a negative test costs
// milliseconds. That makes it affordable to write one for EVERY guard, which
// is exactly what the security guidance asks for.
//
// From compact-runtime 0.20 the constructor and all circuits are async, so
// `deploy`, `call` and `expectRejects` are async too.

import {
  type ChargedState,
  type CircuitContext,
  type CircuitResults,
  type ConstructorContext,
  type ConstructorResult,
  createCircuitContext,
  createConstructorContext,
  CompactTypeField,
  maxField,
  sampleContractAddress,
} from '@midnight-ntwrk/compact-runtime';

export const SIM_COIN_PUBLIC_KEY = '00'.repeat(32);

export interface SimContract<PS> {
  initialState(context: ConstructorContext<PS>, ...args: never[]): Promise<ConstructorResult<PS>>;
  impureCircuits: object;
}

type ImpureOf<C> = C extends { impureCircuits: infer I } ? I : never;
type CircuitName<C> = keyof ImpureOf<C> & string;
type CircuitFn<C, K extends CircuitName<C>> = ImpureOf<C>[K] extends (...a: infer A) => infer R
  ? (...a: A) => R
  : never;
export type CircuitArgs<C, K extends CircuitName<C>> =
  Parameters<CircuitFn<C, K>> extends [unknown, ...infer Rest] ? Rest : never;
export type CircuitResult<C, K extends CircuitName<C>> =
  Awaited<ReturnType<CircuitFn<C, K>>> extends CircuitResults<unknown, infer R> ? R : never;
export type ConstructorArgs<C> = C extends {
  initialState(context: never, ...args: infer A): unknown;
}
  ? A
  : never;

export interface DeployOptions<C, PS, L> {
  contract: C;
  ledger: (state: ChargedState) => L;
  privateState: PS;
  args?: ConstructorArgs<C>;
  coinPublicKey?: string;
}

export class Sim<C extends SimContract<PS>, PS, L> {
  /** The contract's address in this simulation, i.e. what `kernel.self()` returns. */
  readonly address = sampleContractAddress();
  coinPublicKey: string;
  privateState: PS;
  lastContext: CircuitContext<PS> | undefined;

  private state: ChargedState;

  private constructor(
    readonly contract: C,
    private readonly decode: (state: ChargedState) => L,
    state: ChargedState,
    privateState: PS,
    coinPublicKey: string,
  ) {
    this.state = state;
    this.privateState = privateState;
    this.coinPublicKey = coinPublicKey;
  }

  static async deploy<C extends SimContract<PS>, PS, L>(
    opts: DeployOptions<C, PS, L>,
  ): Promise<Sim<C, PS, L>> {
    const coinPublicKey = opts.coinPublicKey ?? SIM_COIN_PUBLIC_KEY;
    const args = (opts.args ?? []) as never[];
    const result = await opts.contract.initialState(
      createConstructorContext(opts.privateState, coinPublicKey),
      ...args,
    );
    return new Sim(
      opts.contract,
      opts.ledger,
      result.currentContractState.data,
      result.currentPrivateState,
      coinPublicKey,
    );
  }

  /** Makes later calls come from this coin public key. */
  as(coinPublicKey: string): this {
    this.coinPublicKey = coinPublicKey;
    return this;
  }

  /** Swaps the private state the next call's witnesses will see. */
  withPrivateState(privateState: PS): this {
    this.privateState = privateState;
    return this;
  }

  /**
   * Calls one impure circuit as a transaction.
   *
   * On success both states move forward. If the circuit throws — a failed
   * assert — the error propagates and NEITHER state changes, which is what
   * makes negative tests safe to run against a shared simulation.
   */
  async call<K extends CircuitName<C>>(
    circuit: K,
    ...args: CircuitArgs<C, K>
  ): Promise<{ result: CircuitResult<C, K>; ledger: L }> {
    const fn = (this.contract.impureCircuits as Record<string, unknown>)[circuit];
    if (typeof fn !== 'function') {
      throw new Error(`${circuit} is not an impure circuit of this contract`);
    }
    const context = createCircuitContext<PS>({
      circuitId: circuit,
      contractAddress: this.address,
      coinPublicKeyOrZswapState: this.coinPublicKey,
      contractState: this.state,
      privateState: this.privateState,
    });
    const out = await (
      fn as (
        ctx: CircuitContext<PS>,
        ...a: unknown[]
      ) => Promise<CircuitResults<PS, CircuitResult<C, K>>>
    ).call(this.contract.impureCircuits, context, ...args);
    this.state = out.context.callContext.currentQueryContext.state;
    this.privateState = out.context.callContext.currentPrivateState as PS;
    this.lastContext = out.context;
    return { result: out.result, ledger: this.decode(this.state) };
  }

  /** The decoded public ledger, exactly as an indexer would present it. */
  ledger(): L {
    return this.decode(this.state);
  }
}

/**
 * Asserts a call fails, optionally with a message.
 *
 * Use it for EVERY guard. Rejections happen locally before proving, so they
 * are nearly free, and an unguarded assert is an assert nobody has checked.
 */
export async function expectRejects(fn: () => unknown, message?: string): Promise<Error> {
  let thrown: unknown;
  try {
    await fn();
  } catch (e) {
    thrown = e;
  }
  if (thrown === undefined) {
    throw new Error(
      `expected a rejection${message ? ` containing "${message}"` : ''}, but the call succeeded`,
    );
  }
  const err = thrown instanceof Error ? thrown : new Error(String(thrown));
  if (message !== undefined && !err.message.includes(message)) {
    throw new Error(`expected a rejection containing "${message}", got: ${err.message}`);
  }
  return err;
}

// ---------------------------------------------------------------------------
// Privacy assertions
// ---------------------------------------------------------------------------
//
// Compiling and passing functional tests prove NOTHING about privacy. Every
// leaky version of a contract compiles and passes. The only way to know is to
// read the public state back and assert on it, which is what these do.

export interface PublicBytes {
  label: string;
  bytes: Uint8Array;
}

const hex = (u: Uint8Array): string => Buffer.from(u).toString('hex');

const isIterable = (v: object): v is Iterable<unknown> =>
  typeof (v as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';

/**
 * Collects every byte string reachable in a decoded ledger: plain fields,
 * struct fields, and the entries of Map, Set and List ADTs.
 *
 * It walks the ledger itself rather than a hand-maintained list of fields, so
 * adding a ledger field automatically brings it under test.
 */
export function collectPublicBytes(ledger: unknown, root = ''): PublicBytes[] {
  const out: PublicBytes[] = [];
  const seen = new Set<object>();
  const walk = (v: unknown, label: string): void => {
    if (typeof v === 'bigint' && v >= 0n && v <= maxField()) {
      CompactTypeField.toValue(v).forEach((bytes, i) => out.push({ label: `${label}.field[${i}]`, bytes }));
      return;
    }
    if (v instanceof Uint8Array) {
      out.push({ label, bytes: v });
      return;
    }
    if (v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${label}[${i}]`));
      return;
    }
    if (isIterable(v)) {
      const isMap = typeof (v as { lookup?: unknown }).lookup === 'function';
      let i = 0;
      for (const entry of v) {
        if (isMap && Array.isArray(entry) && entry.length === 2) {
          walk(entry[0], `${label}[${i}].key`);
          walk(entry[1], `${label}[${i}].value`);
        } else {
          walk(entry, `${label}[${i}]`);
        }
        i++;
      }
      return;
    }
    for (const key of Object.keys(v)) {
      const field = (v as Record<string, unknown>)[key];
      if (typeof field === 'function') continue;
      walk(field, label ? `${label}.${key}` : key);
    }
  };
  walk(ledger, root);
  return out;
}

/**
 * The label of the first public byte string containing `secret`, or null.
 *
 * Containment rather than equality, deliberately: a secret embedded in a
 * larger encoded field is still a leak.
 */
export function findInPublicState(ledger: unknown, secret: Uint8Array): string | null {
  const target = hex(secret);
  if (target.length === 0) return null;
  for (const { label, bytes } of collectPublicBytes(ledger)) {
    if (hex(bytes).includes(target)) return label;
  }
  return null;
}

/** Throws if any named secret appears anywhere in the decoded public ledger. */
export function assertNotInPublicState(
  ledger: unknown,
  secrets: Record<string, Uint8Array>,
): void {
  const leaks: string[] = [];
  for (const [name, bytes] of Object.entries(secrets)) {
    const field = findInPublicState(ledger, bytes);
    if (field !== null) leaks.push(`${name} found in public state at ${field}`);
  }
  if (leaks.length > 0) throw new Error(`privacy invariant broken:\n  ${leaks.join('\n  ')}`);
}
