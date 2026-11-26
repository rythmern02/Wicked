# Wicked — Implementation Plan

Current implementation evidence and ordered remaining work live in [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md). This plan contains target behavior as well as implemented stages; it is not a completion checklist or release sign-off.

Companion to [`PRD.md`](PRD.md). This is the build order, the file map, and the exact verification gate for each stage.

**Principle:** every stage ends with something that compiles and has a test proving it. No stage depends on infrastructure that is not shipped.

---

## 0. Repository layout

```
Wicked/
├── toolchain.json                  # single source of truth for every pinned version
├── package.json                    # npm workspaces
├── tsconfig.base.json
├── compose.yml                     # node + indexer + proof server (local devnet)
├── .tools/compact                  # pinned compact devtools binary (sha256-verified)
│
├── contracts/
│   ├── wicked.compact              # core: vault, compliance, batch auction, settlement
│   ├── attest.compact              # module: Schnorr-attested oracle + KYC credential checks
│   ├── notes.compact               # module: note commitment / nullifier derivation
│   ├── rfq.compact                 # Tier 2 blind RFQ (P2)
│   └── managed/                    # compiler output (gitignored)
│
├── packages/
│   ├── sdk/                        # client: keys, notes, intents, providers, contract API
│   ├── attestor/                   # oracle attestation service (Jubjub Schnorr signer)
│   ├── issuer/                     # KYC credential issuer service
│   ├── matcher/                    # off-chain batch auction matcher + prover
│   └── adapter/                    # Tier 3 SettlementAdapter interface + MockAdapter
│
├── test/
│   ├── sim/                        # in-memory simulator suites (fast, no proofs)
│   └── e2e/                        # local devnet suites (real proofs)
│
└── docs/
    ├── PRD.md
    ├── IMPLEMENTATION_PLAN.md
    ├── ARCHITECTURE.md
    └── THREAT_MODEL.md
```

---

## 1. Build order

### Stage 0 — Foundation
**Goal:** the toolchain is pinned, reproducible, and proven to work.

| Task | Output |
|---|---|
| Pin every version in `toolchain.json` | Matches the verified matrix in PRD §9 |
| Vendor `compact 0.5.3` into `.tools/`, sha256-verified against the published checksum | `.tools/compact` |
| Install compiler `0.36.1` | `compact compile --version` → `0.36.1` |
| npm workspaces, `tsconfig.base.json` (ESM, `moduleResolution: bundler`, strict) | Root config |
| `compose.yml`: node `2.1.101`, indexer `4.4.101`, proof server `9.0.2` | Local devnet |

**Gate:** a trivial Compact file compiles and emits `compiler/`, `contract/`, `zkir/`, `keys/`.

---

### Stage 1 — Cryptographic core
**Goal:** notes, nullifiers, and attestations, proven correct in isolation.

**`contracts/notes.compact`** — a module, no ledger of its own:

| Circuit | Purpose |
|---|---|
| `noteCommitment(assetId, amount, ownerVk, r) -> Bytes<32>` | `persistentCommit`, domain `wicked:note:v1` |
| `nullifierOf(commitment, r) -> Bytes<32>` | `persistentHash`, domain `wicked:nf:v1` — **distinct domain from the commitment**. Keyed off the note's blinding factor, not the owner's secret, so the matcher can prove a settlement without any spending key, while the commitment's binding property keeps exactly one nullifier producible per note |
| `intentDigest(...) -> Vector<4, Field>` | The message both traders sign; `pure`, so the SDK computes the identical value off-chain |

**`contracts/attest.compact`** — a module:

| Circuit | Purpose |
|---|---|
| `verifyPriceAttestation(att, sig, vk) -> []` | `jubjubSchnorrVerify` over `(assetId, midpoint, epoch, flags, expiry)`; asserts freshness with `blockTimeLt` |
| `verifyCredential(cred, sig, vk, path, minPolicyVersion) -> [tier, root]` | Signature valid, unexpired, issuer-marked venue-eligible, policy current, and the account is a **member** of the eligibility tree via `merkleTreePathRoot`. Returns the recomputed root for the contract to check against its live tree, since a module cannot reach the ledger |

**Why these are modules:** they have no ledger state, they are reused by the core contract and by `rfq.compact`, and the `pure` helpers are exported so the SDK and the attestor compute byte-identical digests. This is the pattern the official `zk-loan` example uses for its Schnorr module.

**Gate:** each module compiles. Simulator tests prove a valid signature passes, a forged one fails, an expired attestation fails, a sanctioned account fails.

---

### Stage 2 — Vault (F1)
**Goal:** value enters and leaves, shielded, unlinkable.

**`contracts/wicked.compact`**, public ledger:

```compact
export ledger notes: HistoricMerkleTree<32, Bytes<32>>;   // note commitments
export ledger spent: Set<Bytes<32>>;                       // nullifiers
export ledger assets: Map<Bytes<32>, AssetConfig>;         // registered tradables
export ledger epoch: Counter;
export ledger eligibility: HistoricMerkleTree<20, Bytes<32>>;  // allow-list
export ledger journalHeads: Map<Bytes<32>, Bytes<32>>;     // audit chains
export ledger oracleVk: JubjubPoint;                       // rotatable
export ledger issuerVk: JubjubPoint;                       // rotatable
export ledger admin: Bytes<32>;
export ledger paused: Boolean;
export ledger feeBps: Uint<16>;
```

`HistoricMerkleTree`, not `MerkleTree`: many traders prove concurrently against the tree, and `checkRoot` on the historic variant accepts any *past* root, so a proof built a few blocks ago still verifies. With a plain `MerkleTree` every concurrent proof but one would be invalidated.

| Circuit | Behaviour |
|---|---|
| `deposit(coin, assetId, amount, r)` | Verify credential → `receiveShielded(coin)` → assert `coin.color` matches the registered asset → insert `noteCommitment(...)` |
| `withdraw(notePath, nullifier, amount, recipient)` | Verify credential → prove note membership via `merkleTreePathRoot` + `notes.checkRoot` → assert nullifier unspent → insert nullifier → `sendShielded` to a fresh address |

**Client rule, enforced in the SDK:** the coin passed to `deposit` is a **fresh uniformly-random-nonce coin**, never a wallet coin. The wallet balances it from whichever coins it holds and takes change under fresh nonces. Copying a wallet coin's nonce would hand the funding wallet's linkage to anyone who knows that coin.

**Gate:** deposit → withdraw round-trips in the simulator. `assertNotInPublicState` proves no note secret, no coin nonce, and no credential field appears anywhere in the decoded ledger.

---

### Stage 3 — Compliance gate (F2)
**Goal:** prove eligibility, reveal nothing.

`requireEligible()` is called by every value-moving circuit. It takes the credential, signature and eligibility path from witnesses, verifies them via `attest.verifyCredential`, checks the recomputed root against the live `eligibility` tree, and asserts the credential's `accountTag` equals the key being authorised. Nothing about jurisdiction, tier, or identity is disclosed or stored.

The eligibility tree is `HistoricMerkleTree` **with an explicit `resetHistory()` on revocation**, and the pair is the point. A plain tree would invalidate every in-flight credential proof on each admission. A historic tree alone would keep honouring yesterday's root, so a revoked account could still prove membership. Historic for admissions plus a history reset on revocation gives both: admissions disturb nobody, revocation bites immediately.

**Gate:** negative tests — forged issuer signature, expired credential, restricted jurisdiction, sanctioned account — each rejected with its own assert message. Positive test passes. No credential field in public state.

---

### Stage 4 — Oracle and epochs (F3)
**Goal:** a price the contract can trust, that never touches the ledger.

| Circuit | Behaviour |
|---|---|
| `advanceEpoch(att, sig)` | Admin-gated. Verify the attestation, bump `epoch`, fix the epoch's midpoint commitment, retire the previous epoch's order map |

The attestation carries a `marketClosed` flag. When set, the settlement circuit refuses static-midpoint matching and requires explicit counterparty limit-price overlap (the Dynamic Volatility Band), so a stale Friday close cannot be arbitraged over a weekend.

**`packages/attestor`** signs `(assetId, midpoint, epoch, flags, expiry)` with a Jubjub key, computing the challenge with the **exported `pure` circuit** so signer and verifier agree byte-for-byte. v1 reads a configurable feed adapter; the mock adapter replays a fixture.

**Gate:** attestation signed off-chain verifies in-circuit. A tampered midpoint fails. An expired attestation fails. `marketClosed` switches the matching rule.

---

### Stage 5 — Batch auction and settlement (F4) — the core
**Goal:** two institutions trade, atomically, at the midpoint, in silence.

| Circuit | Behaviour |
|---|---|
| `submitOrder(orderCommitment)` | Phase A. Verify eligibility; record a salted commitment in the epoch's order map. Nothing about the order is public |
| `settleMatch(...)` | Phase D. The whole product |

`settleMatch` enforces, in order:

1. Both compliance credentials valid (via witness).
2. Oracle attestation signed, fresh, for this `assetId` and this `epoch`.
3. Both order commitments open correctly to the revealed orders (`persistentCommit` with each trader's salt).
4. Both Schnorr intents verify against the traders' registered verification keys over `intentDigest(orderCommitment, nullifier, proceedsCommitment, changeCommitment, price, epoch)`.
5. `P_buyLimit >= P_mid >= P_sellLimit`, or band-overlap if `marketClosed`.
6. Strict conservation: `Δequity_A + Δequity_B == 0` and `ΔUSDG_A + ΔUSDG_B + fee == 0`.
7. Both notes prove membership against a historic root; neither nullifier is in `spent`.
8. Insert both nullifiers; append four trader output commitments and a blinded treasury fee note. No public fee accumulator is maintained.

**Factoring, deliberately:** the circuit is written as `settleHalf(side)` called twice, so the Phase-2 `claimContractCall` split-prover path is a refactor, not a rewrite.

**Deleted on purpose:** partial fills. Orders are **discrete lots**, all-or-nothing. This removes combinatorial pre-authorization of output notes entirely.

**`packages/matcher`** runs the epoch state machine, pairs complementary revealed orders at the fixed midpoint, collects signed intents, and submits one `settleMatch` transaction per pair. It holds **no keys and no funds**.

**Gate:** two simulated institutions settle; both balances move correctly; nothing identifying lands on chain. Negative tests: limit-price violation, conservation violation, double-spend, replayed intent, wrong-epoch attestation, forged intent signature — each rejected.

---

### Stage 6 — Selective disclosure (F6)
**Partial:** exact-scope encrypted exports and authenticated whole-history journals are implemented. The scoped ZK completeness construction below remains a target; see the status document for its limits.

**Goal:** the moat.

Key hierarchy in `packages/sdk`:

```
sk_spend     — HSM/MPC. Signs intents. Never exported.
vk_master    — decrypts the account's full note history.
vk_audit     — KDF(vk_master, epochStart, epochEnd, assetId). Read-only, scoped.
```

`vk_audit` cannot derive `sk_spend` — the derivation is one-way by construction.

Each settlement emits a note payload encrypted to the owner's viewing key. The **completeness proof** demonstrates that a disclosed trade log accounts for 100% of the nullifiers that account inserted within the window: the auditor recomputes each disclosed trade's nullifier and checks the set matches the on-chain nullifiers attributable to that account in that range. An omitted trade leaves an unaccounted nullifier and the proof fails.

**Gate:** a scoped key decrypts exactly its window and nothing outside it. Removing one trade from the log makes the completeness proof fail.

---

### Stage 7 — Governance and hardening (F7)
Rotatable `admin`, `oracleVk`, `issuerVk`; asset registration and the eligibility allow-list; a `paused` flag gating every value-moving circuit; epoch pruning so public state stays bounded.

All of it goes through **one** exported circuit, `govern`, dispatching on a `GovAction`. That is forced, not stylistic: a deploy carries one verifier key per exported circuit, and ledger 9 rejects a transaction past a hard size limit. Wicked's sixteen-circuit deploy was refused by the node with `Transaction would exhaust the block limits`; eight deploy in about 19 seconds. The admin surface is where that budget is cheapest to reclaim, so nine governance circuits became one dispatch with a few unused parameters per call. Each branch keeps its own assertions — what is checked did not change, only how it is reached. `packages/sdk/src/govern.ts` builds the argument tuples so call sites stay readable.

**Gate:** rotation tests; an ex-admin is rejected; a paused contract rejects deposits, orders, and settlements. Pre-deployment checklist from the official security guide signed off item by item in `docs/THREAT_MODEL.md`.

---

### Stage 8 — Blind RFQ (F5) — P2
**Partial:** `contracts/rfq.compact` now defines the pure request/quote primitives and the SDK implements blind two-sided quote discovery and selection. Exact size, direction, limit, owner and salt stay out of the maker envelope. These helpers add no provable entry point.

**Remaining:** funded inventory/bond reservation, taker fee escrow, winning-quote execution into the core vault, refunds and verifiable slashing. Follow [RFQ_DESIGN.md](RFQ_DESIGN.md); a signed quote or a bond reference alone does not meet this stage's gate.

---

### Stage 9 — Tier 3 adapter (F8) — gated
`packages/adapter` defines `SettlementAdapter` — `quote()`, `route(bundle)`, `confirm(receipt)` — plus `MockAdapter` and the omnibus bundler (randomized time-bucketed aggregation of multiple users' net flow). A NightMode adapter is written when NightMode ships. **Nothing in Stages 1–8 imports this package.**

---

## 2. Testing strategy

Two layers, both required.

**Simulator (`test/sim`, `*.sim.test.ts`).** In-memory, no network, no proofs. Runs the compiler's JS output against `compact-runtime` via a small vendored harness (`Sim.deploy` / `.call` / `.as()` / `.ledger()`). `compile:fast` (`--skip-zk`) output is enough. Fast enough that every guard gets a negative test. Includes `assertNotInPublicState`, which walks the decoded ledger and fails if any declared secret appears anywhere in it.

> The official harness `@midnightntwrk/mnkit-sim` is at `0.2.0-rc.2` in the examples repo but only `0.0.1` on npm, so Wicked vendors an equivalent harness rather than depending on an unreleased package.

**Devnet (`test/e2e`).** Real node, indexer, and proof server from `compose.yml`. Real proofs. Covers the full lifecycle and the privacy assertions against genuinely published state.

The harness lives in `src/`: `config.ts` reads every endpoint from `toolchain.json`, `wallet.ts` builds the fee-paying wallet and does the ledger 9 balance-sign-finalize dance through wallet SDK 2, and `providers.ts` assembles the Midnight.js 5 provider bundle.

**One wallet, four identities.** A single funded wallet pays every fee, while the admin, both institutions and the matcher are four separate private states. That is the identity model working as designed: ownership, spending authority and compliance eligibility all come from witness material, never from the wallet that submits. The payer wallet is independent of trading ownership. Public per-account journal updates nevertheless reveal the participating account tags; see the privacy limits in the status document.

Run it with `npm run env:up`, then `npm run wait:dust` — **synced is not funded**, and a wallet with no DUST fails opaquely later — then `npm run test:e2e`.

**Non-negotiable test rules, from the official guidance:**

- Compiling and passing tests prove *nothing* about privacy. Read the ledger back and assert on it.
- A failing `assert` rejects locally, before proving and before submission — negative tests are nearly free, so write one for every guard.
- Supply deliberately lying witnesses. An unconstrained witness is a value the prover chooses.
- Tests sharing a wallet cannot run in parallel: `fileParallelism: false`.

---

## 3. Risk register

| Risk | Severity | Response |
|---|---|---|
| NightMode / bridges slip past Q1 2027 | High | **Already contained.** Tier 3 is adapter-gated; v1.0 ships complete without it |
| Contract-to-contract calls stay unshielded-only, blocking the split prover | Medium | v1.0 does not depend on it. Matcher-proved settlement is the shipping design; the circuit is pre-factored for the swap |
| Settlement circuit too large → slow proofs | Medium | Pairwise (not N-way) settlement keeps cost constant in book depth. `transientHash` for in-circuit checks; `persistent*` only for ledger-bound values. Measure gate count per stage, not at the end |
| Matcher observes post-reveal flow | Medium | Stated honestly in the PRD. No price discretion, no forgery, no custody. TEE deployment, self-matching, then split proving |
| Recompile invalidates deployed verifier keys | Medium | Deploy with a maintenance authority from the first mainnet deployment. Pin the toolchain in `toolchain.json` and never bump it for one contract |
| Public state growth | Medium | Epoch-scoped orders; nullifiers are permanent, designed in from Stage 2 |
| Regulatory posture of a non-custodial dark pool | High | Compliance gate is mandatory and pre-deposit, not optional. Legal review before mainnet — a gate on P3, not an engineering task |

---

## 4. Definition of done

Stage N is done when it compiles with the pinned toolchain, has a positive simulator test, has a negative test for **every** assert it introduces, and — for any stage touching private data — has an `assertNotInPublicState` assertion covering each "never on chain" claim it makes.

v1.0 is done when criteria **A1–A10** in PRD §7 are green.
