// Wicked — Tier 3: shielded external routing.
//
// ===========================================================================
// STATUS: SPECIFIED AND TESTED, DELIBERATELY NOT WIRED TO ANYTHING LIVE
// ===========================================================================
// Tier 3 routes unmatched net flow to external venue liquidity — concretely,
// Robinhood Chain, which is real and live (Arbitrum Orbit L2, mainnet 1 July
// 2026, ETH gas, tokenised equities in 120+ countries).
//
// What is NOT live is the path from Midnight to it. Midnight's own public
// roadmap lists "Cross-chain expansion — EVM NightMode" and "new bridges
// between Midnight and other blockchains" as Q4 2026 / Q1 2027 items, with no
// shipped marker against either. The ZILNT whitepaper assumed this
// infrastructure existed. It does not.
//
// So Tier 3 ships as an interface plus a deterministic mock, and NOTHING in
// Tiers 1 and 2 imports this package. Wicked v1.0 is complete and deployable
// without it. When NightMode lands, Tier 3 becomes one implementation of
// `SettlementAdapter` — not a redesign, and not a single change to the core
// contracts.
//
// Building it this way now is cheap and buys three things: the omnibus
// bundling logic is written and tested today; the privacy argument is pinned
// down before there is schedule pressure; and the day the dependency ships we
// are implementing an interface rather than discovering a mismatch.

import { randomInt, randomUUID } from 'node:crypto';

/** Net flow for one asset after internal netting has done all it can. */
export type NetFlow = {
  /** Internal authenticated account identifier. Never included in a bundle. */
  participantId: string;
  assetId: Uint8Array;
  /** Positive to buy from the external venue, negative to sell into it. */
  netLots: bigint;
};

/**
 * A randomised, time-bucketed aggregation of several users' residual flow.
 *
 * The external venue sees ONE pooled protocol contract executing ONE net swap.
 * No individual address, order size or entry price reaches the external
 * ledger. That is the whole privacy argument for Tier 3, and it only holds if
 * bundles are genuinely aggregated — a bundle containing one user's flow is
 * that user's flow in plain sight, which is why `minParticipants` exists and
 * why `bundle` refuses rather than degrading quietly.
 */
export type OmnibusBundle = {
  bundleId: string;
  assetId: Uint8Array;
  netLots: bigint;
  participants: number;
  /** Release time, jittered so bundles are not a predictable heartbeat. */
  releaseAt: number;
};

export type Quote = {
  assetId: Uint8Array;
  lots: bigint;
  /** All-in expected price per lot, including the external venue's own fee. */
  pricePerLot: bigint;
};

export type Receipt = {
  bundleId: string;
  filledLots: bigint;
  averagePricePerLot: bigint;
};

/**
 * The seam between Wicked and any external venue.
 *
 * Implementations: `MockAdapter` today; a NightMode adapter when NightMode
 * ships. Nothing else in the protocol needs to know which is in use.
 */
export interface SettlementAdapter {
  readonly name: string;
  quote(assetId: Uint8Array, lots: bigint): Promise<Quote>;
  route(bundle: OmnibusBundle): Promise<Receipt>;
  confirm(receipt: Receipt): Promise<boolean>;
}

export type BundlerConfig = {
  /**
   * Below this, a bundle is not anonymous and is refused.
   *
   * A one-participant "omnibus" bundle is simply that participant's order,
   * routed in public. Degrading to it silently would be worse than not
   * routing at all, because the user believes they are hidden.
   */
  minParticipants: number;
  /** Bucket width in milliseconds. */
  bucketMs: number;
  /** Jitter in milliseconds, so release times are not a predictable cadence. */
  jitterMs: number;
};

export const DEFAULT_BUNDLER: BundlerConfig = {
  minParticipants: 3,
  bucketMs: 30_000,
  jitterMs: 7_000,
};

export class OmnibusBundler {
  private readonly config: BundlerConfig;

  constructor(config: BundlerConfig = DEFAULT_BUNDLER) {
    if (!Number.isSafeInteger(config.minParticipants) || config.minParticipants < 2 ||
        !Number.isSafeInteger(config.bucketMs) || config.bucketMs <= 0 ||
        !Number.isSafeInteger(config.jitterMs) || config.jitterMs < 0 || config.jitterMs >= 2 ** 48) {
      throw new Error('wicked: invalid omnibus bundler configuration');
    }
    this.config = { ...config };
  }

  /**
   * Aggregates residual flow into one bundle, or refuses.
   *
   * Opposing flow nets out first, which is the cheapest possible execution:
   * flow that cancels never reaches an external venue at all.
   */
  bundle(flows: NetFlow[], now: number = Date.now()): OmnibusBundle | null {
    if (flows.length === 0) return null;
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('wicked: invalid bundle timestamp');

    const assetId = flows[0]!.assetId;
    const assetHex = Buffer.from(assetId).toString('hex');
    if (assetId.length !== 32) throw new Error('wicked: asset ID must be 32 bytes');
    const byParticipant = new Map<string, bigint>();
    for (const flow of flows) {
      if (Buffer.from(flow.assetId).toString('hex') !== assetHex) {
        throw new Error('wicked: cannot bundle different assets');
      }
      if (!flow.participantId) throw new Error('wicked: participant identity is required');
      byParticipant.set(flow.participantId, (byParticipant.get(flow.participantId) ?? 0n) + flow.netLots);
    }
    const residuals = [...byParticipant.values()].filter((lots) => lots !== 0n);
    const netLots = residuals.reduce((sum, lots) => sum + lots, 0n);

    if (residuals.length < this.config.minParticipants) return null;
    if (netLots === 0n) return null; // fully netted: nothing to route

    const bucket = Math.ceil(now / this.config.bucketMs) * this.config.bucketMs;
    const jitter = this.config.jitterMs === 0 ? 0 : randomInt(this.config.jitterMs);
    if (!Number.isSafeInteger(bucket + jitter)) throw new Error('wicked: bundle release timestamp overflow');

    return {
      bundleId: `omnibus-${randomUUID()}`,
      assetId: new Uint8Array(assetId),
      netLots,
      participants: residuals.length,
      releaseAt: bucket + jitter,
    };
  }
}

/** A deterministic adapter for tests and local development. */
export class MockAdapter implements SettlementAdapter {
  readonly name = 'mock';
  private readonly receipts = new Map<string, { fingerprint: string; receipt: Receipt }>();

  constructor(
    private readonly pricePerLot: bigint,
    private readonly slippageBps: bigint = 0n,
  ) {
    if (pricePerLot <= 0n || slippageBps < 0n || slippageBps >= 10_000n) {
      throw new Error('wicked: invalid mock venue price or slippage');
    }
  }

  async quote(assetId: Uint8Array, lots: bigint): Promise<Quote> {
    return { assetId, lots, pricePerLot: this.pricePerLot };
  }

  async route(bundle: OmnibusBundle): Promise<Receipt> {
    if (bundle.netLots === 0n || bundle.assetId.length !== 32 || bundle.participants < 2 ||
        !Number.isSafeInteger(bundle.releaseAt) || bundle.releaseAt > Date.now()) {
      throw new Error('wicked: bundle is invalid or not released');
    }
    const fingerprint = JSON.stringify({ ...bundle, assetId: Array.from(bundle.assetId), netLots: bundle.netLots.toString() });
    const previous = this.receipts.get(bundle.bundleId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('wicked: bundle ID reused with different contents');
      return { ...previous.receipt };
    }
    const magnitude = bundle.netLots < 0n ? -bundle.netLots : bundle.netLots;
    const slip = (this.pricePerLot * this.slippageBps) / 10_000n;
    const receipt = {
      bundleId: bundle.bundleId,
      filledLots: magnitude,
      // Buying pays up, selling gets hit: the sign of the net flow decides.
      averagePricePerLot: bundle.netLots > 0n ? this.pricePerLot + slip : this.pricePerLot - slip,
    };
    this.receipts.set(bundle.bundleId, { fingerprint, receipt });
    return { ...receipt };
  }

  async confirm(receipt: Receipt): Promise<boolean> {
    const issued = this.receipts.get(receipt.bundleId)?.receipt;
    return issued !== undefined && issued.filledLots === receipt.filledLots &&
      issued.averagePricePerLot === receipt.averagePricePerLot;
  }
}
