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

