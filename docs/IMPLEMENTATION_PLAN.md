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
