# Wicked

**Move size in silence.**

A zero-knowledge institutional equity dark pool and selective-disclosure vault on [Midnight](https://midnight.network). Institutions trade tokenized equities at the externally-attested market midpoint with **zero slippage, zero price impact, and zero locked protocol TVL** — then export encrypted trade records checked against authenticated on-chain journals. Scoped ZK completeness remains unfinished.

**Development status:** the core is a tested protocol prototype; the product is not mainnet-ready. Read [the code-backed status and next build order](docs/DEVELOPMENT_STATUS.md). Tier 2 has signed blind quote discovery, with funded execution still pending. Tier 3 remains gated on NightMode, and an independent circuit audit is required before mainnet.

Built against Compact language `0.28.0`, toolchain `0.36.1`, runtime `0.21.0`, ledger 9.

---

## Why

Robinhood Chain is live — an Arbitrum Orbit L2 carrying tokenized equities to 120+ countries since July 2026. Institutional capital still can't trade on it at size, for two structural reasons:

1. **Transparent execution is adverse selection.** Its first-come-first-served sequencer kills gas front-running but leaves execution state public. Rebalancing $5M of tokenized NVDA broadcasts your balance, size and direction to the whole market.
2. **AMMs are the wrong instrument for equities.** They need millions in idle TVL and leak direction through curve impact — to rediscover a price that already exists in the global equity market.

Wicked settles at the attested midpoint instead. The price is exogenous, so impact is zero by construction, and netting needs no inventory, so day-one TVL is $0.

See [`docs/PRD.md`](docs/PRD.md) for the full thesis, and [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md) for the build.

---

## The one idea

Real value lives in **native Midnight shielded coins**, which the contract holds. Positions live as **note commitments** in a Merkle tree, which the contract tracks. Coins move *only* at the perimeter — deposit and withdrawal. **A trade moves no coin at all**: it burns two notes and mints four trader notes plus one treasury fee note.

Settlement creates two nullifiers and five blinded commitments without transferring backing coins. Public journal updates still link the two participating account tags and their settlement time; see the documented privacy limits before relying on the protocol.

```
 deposit ──► [ shielded coin ] ──► vault        ◄── the only time value moves
                                     │
                                 note commitment
                                     │
   trade  ──► burn 2 notes ──► mint 5 notes     ◄── no coin moves. at all.
                                     │
 withdraw ──► burn note ──► [ shielded coin ] ──► fresh, unlinked address
```

---

## Quick start

Prerequisites: Node.js ≥ 22.12, Docker, macOS or Linux.

**1. Install the pinned Compact toolchain.** The repo expects the `compact` devtools binary at `.tools/compact`:

```bash
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/midnightntwrk/compact/releases/latest/download/compact-installer.sh | sh
```

Then put it where the repo looks for it and pin the compiler version from `toolchain.json`:

```bash
mkdir -p .tools && cp "$(which compact)" .tools/compact && ./.tools/compact update 0.36.1
```

**2. Install dependencies and build:**

```bash
npm install
```

```bash
npm run compile:fast
```

**3. Run the full verification gate** — compile, typecheck, and the whole simulator suite:

```bash
npm run verify
```

That needs no network, no proof server and no proving keys. It should finish in a few seconds with 89 simulator tests passing.

**4. Generate real ZK artifacts** (a few minutes, ~365 MB):

```bash
npm run compile
```

**5. Run against a local devnet, with real proofs.** Start the node, indexer and proof server:

```bash
npm run env:up
```

Wait until the fee-paying wallet actually has DUST — synced is not funded:

```bash
npm run wait:dust
```

Then run the suite. Every successful call generates a real proof, so expect several minutes:

```bash
npm run test:e2e
```

Tear it down when you are finished:

```bash
npm run env:down
```

---

## Layout

| Path | What it is |
|---|---|
| `contracts/wicked.compact` | The core contract: vault, compliance gate, batch auction, settlement, governance. Seven exported circuits, and that count is a budget — see below |
| `contracts/notes.compact` | Note commitments, nullifiers, order commitments, signing digests |
| `contracts/rfq.compact` | Pure blind request/quote commitments and signing digests; escrow/execution remain pending |
| `contracts/attest.compact` | In-circuit verification of signed prices and compliance credentials |
| `contracts/witnesses.ts` | Private state and witness implementations |
| `packages/sdk` | Keys, notes, orders, signed intents, auditor view keys, authenticated journal verification |
| `packages/issuer` | The KYC/KYB credential issuer |
| `packages/attestor` | The midpoint price attestor |
| `packages/matcher` | The off-chain batch auction matcher |
| `packages/adapter` | Tier 3 settlement adapter interface + mock (not wired to anything live) |
| `test/sim` | In-memory suites: lifecycle, privacy, adversarial guards, disclosure, adapter — 89 tests |
| `test/e2e` | Devnet suite: the full lifecycle against a real node, indexer and proof server |
| `src/` | Devnet harness: network config, fee-paying wallet, Midnight.js 5 providers |
| `toolchain.json` | Every pinned version. The single source of truth |

---

## What's real, and what isn't

This repo is honest about its dependencies, which is the main thing it corrects from the ZILNT whitepaper it supersedes.

**Implemented in the development protocol** — the shielded vault, ZK compliance gate, signed oracle attestations, pairwise Tier 1 settlement, shielded treasury fees, exact-scope encrypted audit exports, authenticated journal checks, and blind RFQ quote discovery. Auction phase enforcement, funded RFQ execution, durable service/record recovery and scoped ZK completeness remain unfinished. See the status document for the complete acceptance gates.

**Specified, built behind an adapter, not on the critical path** — Tier 3 external routing to Robinhood Chain liquidity. Robinhood Chain is live; the path from Midnight to it is not. Midnight's own roadmap lists EVM NightMode and cross-chain bridges as Q4 2026 / Q1 2027 work with no shipped marker. So Tier 3 ships as a `SettlementAdapter` interface plus a tested mock, and **nothing else in the protocol imports it**. When NightMode lands, Tier 3 is one implementation, not a redesign.

---

## A constraint worth knowing before you add a circuit

A deploy transaction carries one verifier key per exported circuit, and ledger 9 refuses a transaction past a hard size limit. Wicked's first devnet deploy had sixteen exported circuits and the node rejected it outright:

```
RpcError: 1010: Invalid Transaction: Transaction would exhaust the block limits
```

There is no workaround short of a runtime upgrade. Measured on the devnet: **eight exported circuits deploy in about 19 seconds, sixteen are refused.** So the entire admin surface is one `govern` dispatch rather than nine circuits, which bought the budget back for the circuits that carry the protocol. Before adding an exported circuit, check the deploy still lands, and prefer extending `govern`.

## Security

Read [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) before changing a circuit.

Two rules dominate everything else here:

**Compiling and passing tests prove nothing about privacy.** Every leaky version of a contract compiles and passes its happy-path tests. `test/sim/privacy.sim.test.ts` reads the public ledger back and asserts on it, with one assertion per "never on chain" claim.

**A witness you don't constrain is a value the prover chooses.** Every witness in `wicked.compact` is signature-checked, re-derived from a commitment, or proven against a Merkle root before it is used. The adversarial and hardening suites exercise forged inputs and unauthorized transitions, because a failing assert rejects locally before proving and therefore costs almost nothing.

---

## License

Apache-2.0.
