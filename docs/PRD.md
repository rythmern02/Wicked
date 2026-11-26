# Wicked — Product Requirements Document

**Move size in silence.**

> Implementation review, 2026-11-30: this document describes the target product. See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) for code-backed status and remaining gates, and [RFQ_DESIGN.md](RFQ_DESIGN.md) for the unfinished funded RFQ lifecycle. The current disclosure verifier is a versioned hash-chain check, not a ZK scoped completeness proof. Mainnet is not ready.

| | |
|---|---|
| **Product** | Wicked Protocol |
| **Version** | 1.0 (supersedes *ZILNT Protocol Technical Whitepaper v2.0*) |
| **Execution layer** | Midnight Network — Compact language `0.28.0`, toolchain `0.36.1`, runtime `0.21.0`, ledger 9 |
| **Status** | Verified against the live toolchain and the official docs on 2026-11-30 |
| **Document owner** | Protocol engineering |

---

## 0. What changed from the ZILNT whitepaper, and why

This PRD is a rebrand **and a correction**. The whitepaper's market thesis is sound and survives intact. Several of its technical claims do not survive contact with the actual Midnight stack. Shipping the whitepaper as written would produce a demo that cannot be deployed.

Every claim below was checked against the live compiler (`compact 0.36.1`, installed and running in this repo at `.tools/compact`), the official documentation, the published npm registry, and Midnight's own public roadmap.

| Whitepaper claim | Verified reality | What Wicked does instead |
|---|---|---|
| Tier 3 routes to Robinhood Chain via "Nightmode / relayer mesh" | **Robinhood Chain is real and live** (Arbitrum Orbit L2, mainnet 1 Jul 2026, ETH gas, ~200 tokenized equities, 120+ countries). **NightMode is not.** Midnight's own roadmap lists "Cross-chain expansion — EVM NightMode" and "new bridges between Midnight and other blockchains" as **Q4 2026 / Q1 2027 planned work**, with no shipped marker. | Tier 3 is specified now and built behind a **`SettlementAdapter` interface** with a deterministic mock. The protocol ships complete without it. When NightMode lands, we implement one adapter and Tier 3 turns on with no change to the core contracts. **No part of the critical path depends on unshipped infrastructure.** |
| Oracle midpoint sourced from "Chainlink / Pyth feeds" on-chain | Midnight has **no oracle integration, native or third-party**. The word "oracle" does not appear on Midnight's roadmap. There is no on-chain price feed to read. | Prices enter as **Jubjub Schnorr-signed attestations verified inside the circuit** with `jubjubSchnorrVerify` from the Compact standard library, bound to `(assetId, midpoint, epoch, expiry)`. This is the only sound design on Midnight, and it is strictly better than reading a feed: the signature is checked in-circuit, so a compromised relay cannot inject a price. Chainlink/Pyth data is the *input* to our attestor, not an on-chain dependency. |
| `Poseidon(...)` for commitments and nullifiers | Compact exposes `transientHash`/`transientCommit` (circuit-native, `Field`, **unstable across upgrades**) and `persistentHash`/`persistentCommit` (SHA-256, `Bytes<32>`, stable). There is no `Poseidon` symbol. | `persistentCommit` for every note commitment and `persistentHash` for every nullifier, because those are written to the ledger and **must** survive a protocol upgrade. `transientHash` only for in-circuit checks that are never stored. |
| `ledger { ... }` block; `Set<Field>`; `MerkleTree<32, Field>` | The block form is a parse error in 0.28. Trees and sets of `Field` are legal but wrong here: `Field` is the transient domain. | Individual `export ledger` declarations. `HistoricMerkleTree<32, Bytes<32>>` for note commitments — **historic**, so a proof built against a slightly stale root still verifies, which is mandatory when many traders prove concurrently. `Set<Bytes<32>>` for nullifiers. |
| Batch matching of many orders in one circuit | Compact fully unrolls every `for`, `map`, and `fold` at compile time. An N-way batch is N copies of the body in the circuit. Nested loops are "the most common source of circuit size explosions." | **Pairwise atomic settlement.** The matcher is an off-chain batch auction; the circuit settles one pair. Proof cost is constant regardless of book depth. |
| `assert(executionPrice == quote.midPrice)` against a public price map | Storing a live price map on the public ledger publishes the entire book's reference price history and costs a ledger write per tick. | The price never touches the ledger. The signed attestation is a **witness**, verified in-circuit, with freshness enforced by `blockTimeLt` on the attestation's expiry. |
| Protocol-held `activeOrders: Map<Field, Bytes<32>>` | Correct in shape, but a `Map` on the public ledger **grows forever and every entry is public**. The docs are explicit: "Design the bound in from the start, because you cannot retroactively shrink public state." | Orders are **epoch-scoped**. Each epoch has its own commitment map, retired after settlement. Nullifiers are domain-separated per epoch so old sets can be pruned. |

**One more correction, and it is the important one.** The whitepaper never answers the hardest question in the design: *a zero-knowledge settlement needs both counterparties' private witnesses, but each witness lives on a different machine and must never leave it.* Section 4 answers it.

---

## 1. Thesis

Institutional capital cannot trade tokenized equities on-chain at size. Two structural reasons, neither of which is solved by another AMM:

**1. Transparent execution is adverse selection.** Robinhood Chain uses a first-come-first-served sequencer, which kills priority-gas front-running but leaves execution state fully public. An institution rebalancing $5M of tokenized NVDA on Uniswap or Morpho broadcasts wallet balance, order size, and directional intent to the entire market. The result is copy-trading and spread widening — a tax measured in basis points per trade, paid forever.

**2. AMMs are the wrong instrument for equities.** An AMM needs millions in idle TVL and leaks direction through curve impact. Tokenized equities do not need on-chain price discovery at all: their reference price is anchored to the global equity market (NBBO). Paying an AMM to rediscover a price that already exists is pure deadweight loss.

**Wicked's answer:** a zero-knowledge institutional dark pool that settles at the externally-attested midpoint, with **zero locked protocol TVL on day one** and **zero price impact by construction**. Institutions trade in silence and produce cryptographic compliance proofs and time-scoped auditor view keys on demand.

### Why Midnight, specifically

This is not a chain-agnostic design. It requires three things that only Midnight provides together:

1. **A dual-state model.** Private witness execution on the client, public verification on the ledger. Order limits and balances never leave the trader's machine in plaintext.
2. **Native shielded value (Zswap).** Hidden balances, nullifiers, and commitment trees at the *protocol* level — audited, free, and already there. We do not reimplement a privacy layer.
3. **In-circuit signature verification.** `jubjubSchnorrVerify` and `secp256k1EcdsaVerify` in the standard library make attested off-chain data (prices, KYC credentials) first-class inputs to a proof.

A transparent EVM chain can have (2) via a mixer but never (1). A pure UTXO privacy chain has (1) and (2) but cannot express a programmable order book with conditional limit-price logic and compliance circuits.

---

## 2. Users and the offer

### 2.1 Who pays

| Segment | Pain today | What Wicked sells them |
|---|---|---|
| **Offshore prop desks & hedge funds** | Every rebalance is front-run on public venues | Zero-slippage midpoint execution, 5–8 bps/side, nothing visible on chain |
| **Family offices & corporate treasuries** | Block size moves the market; OTC desks are slow and bilateral | Blind RFQ block desk, 15–20 bps, counterparty never learns identity or full balance |
| **Privacy-conscious mid-size desks** | Small orders still leak portfolio composition | Shielded routing, 10 bps over base venue fee |
| **Regulated funds, RWA issuers, custodians** | Privacy and auditability are treated as opposites | Enterprise Compliance Vault: scoped auditor view keys + ZK completeness proofs, $2–5k/mo |

### 2.2 The offer, stated plainly

> *Trade tokenized equities at the exact market midpoint, with zero slippage and zero market impact, where nobody — not the counterparty, not the operator, not the chain — learns your position. Produce a regulator-ready audit trail in one click, cryptographically proven complete.*

The compliance product is the moat, not a feature. Once a fund administrator, a tax package, and an offshore regulator have integrated Wicked's view-key format, switching venues means re-integrating three parties. That is a durable switching cost that a liquidity incentive cannot buy.

### 2.3 Why this wins where others can't

Dark pools are winner-take-most. Internal match rate rises with flow; execution cost falls toward zero; a new entrant must out-subsidize a venue whose marginal cost is already near zero. The flywheel is: **flow → match rate → cost advantage → more flow.** We do not need a token to start it. We need the first five desks.

---

## 3. Scope

### 3.1 In scope for v1.0 (ships complete, on Midnight, no external dependencies)

| # | Capability |
|---|---|
| F1 | **Shielded Vault** — deposit and withdraw tokenized equities and USDG as native Midnight shielded coins; balances represented as private note commitments |
| F2 | **ZK Compliance Gate** — prove non-restricted jurisdiction, valid accreditation tier, unexpired credential, and sanctions-list non-membership without revealing any PII |
| F3 | **Attested Midpoint Oracle** — Schnorr-signed `(assetId, midpoint, epoch, expiry)` verified in-circuit, with a dynamic volatility band for closed-market hours |
| F4 | **Tier 1: Midpoint Batch Auction** — sealed-bid commit/reveal per epoch, pairwise atomic settlement at the attested midpoint, zero price impact |
| F5 | **Tier 2: Blind RFQ** — size-bucketed quote requests to whitelisted market makers; MM sees asset pair and size bucket only; slashing bond and taker commitment fee |
| F6 | **Selective Disclosure** — hierarchical keys (spend / master view / scoped audit), time-and-asset-scoped auditor view keys, and a **ZK completeness proof** that a disclosed trade log accounts for 100% of that account's spent nullifiers |
| F7 | **Governance** — rotatable admin, oracle key, and KYC issuer key; updatable sanctions root; pausable; bounded, epoch-pruned public state |

### 3.2 Specified, built behind an adapter, **not** on the critical path

| # | Capability | Blocked on |
|---|---|---|
| F8 | **Tier 3: Omnibus external routing** to Robinhood Chain liquidity | Midnight EVM NightMode / bridges — **Q4 2026–Q1 2027 roadmap, not shipped**. Ships as `SettlementAdapter` + `MockAdapter` with a full test suite, so the day NightMode lands this is one implementation, not a redesign. |

### 3.3 Explicitly out of scope for v1.0 — deleted on purpose

The best part is no part. Each of these was in the whitepaper or an obvious temptation, and each is removed:

- **Partial fills.** v1.0 settles **all-or-nothing in discrete lots**. Partial fills force every trader to pre-authorize a combinatorial set of output notes. Discrete lots delete the entire problem and cost nothing an institution cares about — block desks already trade in clips.
- **Confidential margin / prime brokerage (whitepaper Phase 4).** A lending protocol with hidden liquidation prices is a second product. It depends on Wicked's vaults existing first.
- **A protocol token.** Revenue from day one; no inflationary incentives. Adding a token adds a securities analysis in every jurisdiction we are selling into.
- **On-chain order book.** Public state that grows forever is a liability. The book is off-chain and ephemeral; only commitments and nullifiers are durable.
- **Custom proving infrastructure.** Local proof server on `:6300`, per the docs. Remote proving is a trust decision we will not make for our users.

---

## 4. Architecture

### 4.1 The hybrid value model — the central design decision

Midnight already provides a shielded value layer: Zswap coins give hidden balances, nullifiers, and a commitment tree at the protocol level. Reimplementing that inside a contract would cost a SHA-256 hash per Merkle level per proof and buy nothing.

But Zswap alone cannot express *"settle these two positions against each other at price P, only if both limit prices are satisfied and value is conserved."* That requires a contract.

So Wicked splits the two concerns:

| Layer | Mechanism | Moves when |
|---|---|---|
| **Perimeter: real value custody** | Native Midnight **shielded coins** (`receiveShielded` / `sendShielded`), held by the contract | Only on **deposit** and **withdrawal** |
| **Interior: position accounting** | Contract-side **shielded note commitments** in a `HistoricMerkleTree<32, Bytes<32>>`, spent by domain-separated nullifiers | On every **trade** |

**The consequence is the whole product.** A trade burns two notes and mints five, including the treasury fee note (two proceeds, two change). **No coin moves. No value crosses the chain's shielded perimeter.** There is nothing for an observer to size, time, or attribute — not even a shielded transfer. The only on-chain evidence that a trade happened is two new nullifiers and four new commitments, indistinguishable from any other pair of notes.

That is also precisely why protocol TVL is $0 on day one: the pool holds only what users have deposited for their own account, and internal netting requires no inventory whatsoever.

A note is:

```
C_note = persistentCommit([assetId, amount, ownerVk], r)
```

and its nullifier is:

```
N = persistentHash(["wicked:nf:v1", C_note, r])
```

Domain-separated — `wicked:nf:v1` is never the commitment domain — and keyed off the note's own blinding factor rather than the owner's secret key.

**That choice is what makes matcher-proved settlement possible at all.** The textbook construction, `N = PRF_sk(C_note)`, forces the note's owner to be the prover, which is exactly what Wicked cannot have. Keying off `r` instead lets any prover recompute the nullifier, while the *binding* property of the commitment pins `r` to a single value — so for a given note there is exactly one nullifier anyone can produce, and a trader cannot forge a second one to double-spend their own note. The circuit recomputes both the commitment and the nullifier, so neither is taken on trust.

Revealing `r` for a consumed note costs nothing: the matcher already learns that note's contents from the revealed order, and the note dies in the same transaction. **Authority to spend does not come from knowing `r`** — it comes from a Schnorr signature under the key whose `ownerTag` is sealed inside the commitment. Knowing `r` lets you read a note; only the spending key lets you move it.

### 4.2 Two-party atomic settlement without sharing secrets

**The problem the whitepaper does not address.** Settling Alice against Bob requires proving facts about *both* their private states. Alice's secret is on Alice's machine. Bob's is on Bob's. Neither will send it to the other or to us, and whoever generates the proof sees every witness value in the clear — the docs are explicit about this.

**The solution: price-fixed signed intents.**

A batch auction fixes the execution price *before* anyone commits to an executable order. Because the price is fixed, each trader's output notes are fully determined. So each trader can precompute their own outputs and **sign an intent** authorizing exactly that settlement, using a Jubjub Schnorr signature over:

```
msg = (orderCommitment, nullifier, proceedsCommitment, changeCommitment, price, epoch)
```

The matcher collects two complementary signed intents and generates the proof. **It never holds either secret key** — it holds two signatures and two sets of precomputed commitments. The circuit verifies both signatures against the traders' registered verification keys with `jubjubSchnorrVerify`, checks both limit prices, enforces conservation of value, inserts both nullifiers, and appends four trader output commitments and one shielded treasury fee note. Atomic, in one transaction.

**What the matcher learns, and why it cannot exploit it.** The matcher sees the revealed orders of the epoch — as every dark pool operator does. It cannot act on them:

1. **No price discretion.** Execution is at the Schnorr-signed oracle midpoint. There is no price the matcher can choose, so there is nothing to extract.
2. **No forgery.** Settlement requires a valid signature from each trader's registered key.
3. **No front-running inside the epoch.** Orders are sealed commitments until the reveal deadline; by the time the matcher can read them, the price is already fixed and the epoch is closed.
4. **No custody.** Output notes are committed to the *traders'* keys. The matcher cannot spend them, and it never touches a coin.

The residual risk is honest and stated: the matcher observes post-reveal flow, so it can infer aggregate direction across epochs. Mitigations in order of deployment: run the matcher in a TEE; permit self-matching so a trader can prove their own pair; and the Phase-2 path below, which removes the matcher's visibility entirely.

**Phase 2 — split proving via `claimContractCall`.** Ledger 9 added contract-to-contract calls and the kernel primitive `claimContractCall(addr, entry_point, comm)`, which *"requires the presence of another contract call in the containing transaction, with a matching address, entry point hash, and communication commitment, that is not claimed by any other call."* That is exactly a two-party atomic settlement: Alice and Bob each prove their own half against a shared communication commitment, and the ledger enforces that both halves land together or neither does. Neither party — and no matcher — ever sees the other's witness.

We do not build on it in v1.0, because the ledger 9 notes state contract-to-contract calls are "limited to unshielded data" in this first phase. The settlement circuit is factored into independently-provable halves from day one so this is a swap, not a rewrite.

### 4.3 The three-tier liquidity waterfall

Every order walks the waterfall in order and stops at the first tier that fills it.

**Tier 1 — Midpoint batch auction (`$0` LP capital, 5–8 bps/side).** Discrete epochs. Phase A: traders submit sealed order commitments. Phase B: the epoch's oracle midpoint `P_mid = (P_bid + P_ask)/2` is attested and fixed. Phase C: traders reveal and sign executable intents. Phase D: the matcher pairs complementary orders and settles each pair atomically at `P_mid`. Both sides capture half the bid-ask spread. Zero price impact — the price is exogenous.

**Tier 2 — Blind RFQ (`$0` idle TVL, 15–20 bps).** Orders exceeding internal netting broadcast a quote request carrying **only the asset pair and a size bucket** — never identity, exact size, or balance. Whitelisted market makers quote from their own balance sheet and inject just-in-time liquidity at the instant the taker signs the winning quote, settling into the shielded vault. Market makers post a refundable slashing bond; takers escrow a small shielded commitment fee, so neither side can farm free optionality by spamming RFQs for price discovery.

**Tier 3 — Shielded external routing (10 bps surcharge).** *Adapter-gated; see §3.2.* Unmatched net flow from multiple users is aggregated into a single randomized, time-bucketed **Omnibus Execution Bundle** and routed to external venue liquidity. The external venue sees one pooled protocol contract executing a net swap. No individual address, size, or entry price reaches the external ledger.

### 4.4 Lifecycle

```
                     ┌──────────────────────────────────────────┐
                     │  OFF-CHAIN (never leaves the client)     │
                     │  spend key · note secrets · order limits │
                     └───────────────────┬──────────────────────┘
                                         │ witnesses
┌────────────────┐   signed credential   ▼
│  KYC Issuer    │──────────────────► ┌─────────────────────────┐
└────────────────┘   (Jubjub Schnorr) │                         │
                                      │   Wicked Core Contract  │
┌────────────────┐   signed midpoint  │   (Compact, ledger 9)   │
│ Oracle Attestor│──────────────────► │                         │
└────────────────┘                    │  HistoricMerkleTree     │
                                      │  nullifier Set          │
┌────────────────┐   signed intents   │  epoch order Map        │
│    Matcher     │──────────────────► │  shielded coin vault    │
└────────────────┘   + the proof      └────────────┬────────────┘
                                                   │
                     ┌─────────────────────────────▼────────────┐
                     │ PUBLIC LEDGER: nullifiers, commitments,  │
                     │ roots, epoch counter. Nothing else.      │
                     └──────────────────────────────────────────┘
```

**Stage 1 — Onboarding.** One-time off-chain KYB/KYC with an accredited issuer (TRM/Chainalysis screening). The issuer signs a credential `{accountTag, tier, policyVersion, venueEligible, expiry}` with a Jubjub key. Every subsequent deposit or trade proves in-circuit that the signature verifies under the registered issuer key, the credential is unexpired, the issuer marked the holder venue-eligible, the screening policy is current, and the account is a **member of the live eligibility tree**. **No PII, no jurisdiction, no tier is ever written to the ledger.**

Two deliberate departures from the whitepaper here. First, this is an **allow-list membership proof, not a sanctions-list non-membership proof**. Proving absence from a plain Merkle tree is not possible — it needs a sorted or indexed tree and a much heavier circuit — and the two are equivalent in effect, since the issuer computes the allow-list by subtracting the sanctions list from the screened set. Membership is cheap, sound, and operationally better. Second, **the jurisdiction check lives with the issuer, not in the circuit**. Every `Set.member` and `Map.lookup` on a Midnight ledger requires disclosing the key, so checking a jurisdiction code on chain would publish each trader's jurisdiction — a defeat, not a trade-off, for a venue whose whole proposition is that nothing is observable. The licensed issuer, which already knows the restricted set and is the party legally accountable for the determination, collapses it into one signed `venueEligible` bit instead.

The credential's `accountTag` is the holder's `ownerTag`, and the circuit asserts the two are equal before any note moves. Without that binding a credential would be a generic venue pass that anyone could present alongside somebody else's note.

**Stage 2 — Deposit.** The client builds a *fresh-nonce* shielded coin (never a wallet coin — copying a wallet coin's nonce would link the deposit to the funding wallet and to every coin derived from it) and sends it to the contract via `receiveShielded`. The contract mints `C_note` into the commitment tree. The balance is now shielded and unlinkable.

**Stage 3 — Order.** The client computes its nullifier locally and submits a salted commitment `persistentCommit([side, assetIn, assetOut, lots, limitPrice, expiry], salt)`. Nothing about the order is public.

**Stage 4 — Settlement.** As §4.2. The circuit enforces: both compliance credentials valid; the oracle attestation signed, fresh, and for this asset and epoch; `P_buyLimit ≥ P_mid ≥ P_sellLimit`; strict conservation of value net of protocol fees; both nullifiers unspent. It then inserts both nullifiers and appends four trader output commitments and one treasury fee note.

**Stage 5 — Withdrawal.** Burn a note by revealing its nullifier and proving ownership; the contract sends a shielded coin to a fresh, unlinked address. On-chain linkability is broken while compliance provenance is preserved.

**Stage 6 — Selective disclosure.** Every account derives `sk_spend` (held in HSM/MPC), `vk_master` (decrypts full history), and scoped `vk_audit = KDF(vk_master, epochStart, epochEnd, assetId)`. For a tax filing or regulatory audit, the institution exports `vk_audit` plus a **ZK completeness proof** that the disclosed log accounts for 100% of the nullifiers that account spent in that window — proving no transaction was omitted. View keys are strictly read-only: `vk_audit` cannot derive `sk_spend`.

---

## 5. Threat model

| Attack | Mitigation | Enforced where |
|---|---|---|
| **Order-size inference via external venues** | Tier 3 aggregates multiple users' net flow into randomized, time-bucketed omnibus bundles before touching external AMMs | Adapter (F8) |
| **Weekend / after-hours oracle arbitrage** | When NYSE/NASDAQ are closed, the attestation carries a `marketClosed` flag; the contract switches from static-midpoint matching to a **Dynamic Volatility Band** requiring explicit limit-price overlap between counterparties rather than a stale Friday close | Circuit |
| **Stale or forged price** | Price is a Schnorr-signed attestation verified in-circuit, bound to `(assetId, epoch)`, with expiry enforced by `blockTimeLt`. A compromised relay cannot inject a price without the attestor key | Circuit |
| **Malicious matcher** | No price discretion (midpoint is signed), no forgery (both intents signed), no custody (outputs committed to traders' keys), no intra-epoch front-running (sealed until reveal) | Protocol design + circuit |
| **Lying witness** | Every witness is prover-controlled and unconstrained by default. Every witness value is range-asserted and cross-checked against a signature or a commitment before use. Adversarial tests supply deliberately wrong witnesses for each guard | Circuit + test suite |
| **Double-spend of a note** | Domain-separated nullifier, recomputed in-circuit from the note commitment and its blinding factor so only one value is producible, inserted into a `Set<Bytes<32>>` after membership is asserted false | Circuit |
| **Replay of a signed intent** | Intent message binds `(nullifier, epoch)`; the nullifier can be inserted once, ever | Circuit |
| **RFQ griefing / free optionality** | MM posts a refundable slashing bond; taker escrows a shielded micro-commitment fee | Circuit |
| **Sanctions contamination of the anonymity set** | Pre-deposit ZK sanctions check — illicit funds never enter the pool, so institutional LPs face no pool-contamination risk | Circuit |
| **Auditor key misuse** | `vk_audit` is read-only by construction and cryptographically scoped to a specific epoch range and asset class; it cannot derive `sk_spend` | Key derivation |
| **Coin-nonce linkage** | Deposits use fresh uniformly-random nonces, never wallet coin nonces. No user coin nonce is ever written to public state — only salted commitments, reopened from a witness | Client + circuit |
| **Unbounded public state** | Orders are epoch-scoped and retired as they settle, so `orders` tracks live interest rather than history. The nullifier set is append-only and cannot be pruned — a nullifier you retire is a note that can be spent twice — as in every shielded protocol; growth is linear in trades at 32 opaque bytes each | Contract design |
| **Proof server sees witnesses in the clear** | Local proof server on `localhost:6300` is the default and the only supported configuration | Client config |

---

## 6. Business model

Revenue from day one. No inflationary incentives. No token.

| Stream | Fee | Customer |
|---|---|---|
| Tier 1 midpoint matching | 5–8 bps/side (cheaper than AMM fees *and* zero slippage) | Offshore funds, prop desks, HNW |
| Tier 2 blind RFQ block desk | 15–20 bps execution | Family offices, corporate treasuries |
| Tier 3 shielded routing | 10 bps privacy surcharge over base venue fee | Privacy-conscious retail and mid-size desks |
| **Enterprise Compliance Vault** | **$2,000–5,000/mo** — automated auditor view-key portals, HSM integration | Regulated funds, RWA issuers, custodians |

Fees accrue in shielded USDG to a protocol treasury note; fee *rates* are public ledger state, fee *amounts per trade* are not.

### Defensibility

1. **Dark liquidity network effect.** Match rate compounds with flow; marginal execution cost trends to zero; entrants must out-subsidize a venue with no inventory cost.
2. **Compliance standard lock-in.** Once administrators, tax software, and regulators consume Wicked's view-key format, switching imposes audit and operational friction that no fee rebate offsets.
3. **Expansion into confidential prime brokerage.** Once institutions hold shielded equity positions in Wicked vaults, lending USDG against them with hidden liquidation prices is the natural second act — and it is only available to whoever holds the vaults.

---

## 7. Success criteria

### v1.0 is done when every one of these is true

| # | Criterion | How it is verified |
|---|---|---|
| A1 | Every contract compiles with `compact 0.36.1`, language `0.28.0`, with ZK keys generated | `npm run compile` in CI |
| A2 | Two institutions trade a tokenized equity against USDG at the attested midpoint, end to end | Simulator suite + local devnet suite |
| A3 | **No secret reaches public state** — note secrets, order limits, credentials, identities | `assertNotInPublicState` over the decoded ledger, one assertion per "never on chain" claim |
| A4 | Every guard has a negative test with a deliberately lying witness | Adversarial test suite; failing asserts reject locally, before proving |
| A5 | A forged price attestation, an expired credential, and a sanctioned account are each rejected | Negative tests |
| A6 | A double-spent note and a replayed intent are each rejected | Negative tests |
| A7 | A scoped auditor view key decrypts exactly its window — and nothing outside it | Disclosure test |
| A8 | A completeness proof detects an omitted transaction | Disclosure test |
| A9 | Tier 3 adapter interface is exercised by a mock with no core-contract changes | Adapter test |
| A10 | Pre-deployment security checklist from the official guide passes, item by item | `docs/THREAT_MODEL.md` sign-off |

### Commercial criteria (post-launch)

| Horizon | Target |
|---|---|
| Launch + 90 days | 3–5 anchor desks onboarded; Tier 1 internal match rate ≥ 40% |
| Launch + 180 days | 2+ JIT market makers live on Tier 2; first Compliance Vault contract signed |
| Launch + 12 months | Internal match rate ≥ 65%; Compliance Vault ARR covers protocol operating cost |

---

## 8. Roadmap

| Phase | Scope | Gate |
|---|---|---|
| **P1 — Core** | F1, F2, F3, F4, F7. Full simulator + devnet suites. Two institutions trading privately, with a regulator decrypting one trade via a scoped view key. | A1–A8 green |
| **P2 — Depth** | F5 (Blind RFQ), F6 completeness proofs hardened, live equity feeds into the attestor, Preview/Preprod deployment, third-party circuit audit | External audit clean |
| **P3 — Reach** | F8 Tier 3 live against NightMode when it ships; mainnet; anchor desk and market-maker onboarding | NightMode GA |
| **P4 — Prime** | Confidential margin: borrow USDG against shielded equities with hidden health factors and atomic ZK liquidations | P3 stable |

---

## 9. Verified toolchain

Pinned in `toolchain.json`. Every version below was confirmed against the published compatibility matrix **and** the live npm registry on 2026-11-30.

| Component | Version |
|---|---|
| Compact language | `0.28.0` |
| Compact toolchain (`compact compile`) | `0.36.1` |
| Compact devtools (`compact`) | `0.5.3` |
| Compact runtime | `0.21.0` |
| Compact.js | `3.0.2` |
| Midnight.js | `5.0.1` |
| Wallet SDK | `2.0.1` |
| On-chain runtime | `@midnightntwrk/onchain-runtime-v4` `4.0.2` |
| Ledger | `@midnightntwrk/ledger-v9` `1.0.2` |
| Proof server | `9.0.2` |
| Indexer | `4.4.101` |
| Node | `2.1.101` |
| Node.js | `≥ 22.12` |

Hard constraints that follow from these versions, and that the implementation must respect:

- Midnight.js 5 is **ESM-only**; `setNetworkId()` is gone, replaced by `providers.config = { networkId, ttlSeconds }`.
- Compiled artifacts must ship their `compiler/` directory; the ZK config provider verifies against `contract-manifest.json`.
- From compact-runtime 0.20, **the constructor and all circuits are `async`**.
- Recompiling changes verifier keys. A deployed contract is moved to new keys only through its maintenance authority.
