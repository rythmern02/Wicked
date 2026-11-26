# Tier 2 Blind RFQ — implementation boundary and next contract work

The discovery primitives in `contracts/rfq.compact` and `packages/sdk/src/rfq.ts` are implemented and tested. This document specifies the missing funded lifecycle. It is not an assertion that the lifecycle exists.

## Discovery protocol

A maker receives `{ terms: { venue, assetId, quoteAssetId, sizeBucket, expiry }, commitment }`. The salted commitment binds those terms plus the taker's owner tag, direction, exact lot count and limit. Only the taker holds the opening during discovery. Buckets have fixed, versioned inclusive bounds; custom bounds that isolate one quantity are not permitted.

The maker returns a two-sided bid/ask for the entire bucket. Its Schnorr signature binds the complete request context, maker tag, bond reference, bid, ask, expiry, random nonce and monotonically increasing revision. A retry must retransmit the existing signed quote. Re-signing different terms at the same revision is rejected by the local book. Quote revisions, maker policies and selections are not currently persisted or posted on chain.

The taker's local book chooses the highest bid for a sell or the lowest ask for a buy that satisfies the committed limit. Price ties break by maker tag, so arrival order cannot manipulate the tie-break. It rejects wrong-venue/request signatures, unapproved keys/bond references, crossed quotes, expired quotes, stale revisions and opening substitution. It retains at most one quote per approved maker and permits at most 256 configured makers.

**A reference to a bond is not a bond. A signed quote is not a funded fill.** The current API has no escrow or execute operation and must not be connected to a production trade button.

## Funded lifecycle to implement

| Transition | Required in-circuit evidence and state |
|---|---|
| Maker admission | Governance-approved maker key, live compliance, required tier and allowed pairs; define rotation and removal with outstanding obligations |
| Reserve inventory/bond | Spend authenticated unspent vault notes into contract escrow, reserve the full bucket maximum, bind reservation to venue/request/maker/expiry, forbid reuse of the same backing across outstanding quotes |
| Open request | Verify the taker's compliance and opening, consume an owner-authorized quote-asset fee note into request-specific escrow, bind all terms, enforce request uniqueness and deadlines |
| Commit winning quote | Verify maker signature and revision, active funded reservation, taker authorization, bucket bounds and committed limit; atomically choose one winner and fix a settlement deadline |
| Execute | Consume both escrows once, compute transfer amounts from exact lots, registered lot size and the signed RFQ price, enforce Tier 2 fees and conservation, and create trader/treasury output notes plus authenticated journals |
| Expire/refund | Permissionless deadline execution with fixed refund recipients; release unused inventory and bonds, apply the specified taker-fee policy; no caller-chosen recipients |
| Proven misconduct | Require attributable signed evidence and a unique claim; slash only the associated reserved bond and prohibit replay |

Quotes covering both directions need sufficient reserved equity **and** quote inventory for the whole bucket, or a different cryptographically reviewed construction. Reusing the current revealed `Leg` to ask a maker for its final signature exposes the taker's exact size and direction. That does not satisfy blind quote discovery if requested before the winner is selected. Maker authorization must cover constrained settlement formulas and maker-owned outputs without requiring a second exact-size message. Receipt delivery must let the maker recover its own resulting notes without publishing the taker's size.

The maker necessarily learns its own executed fill through inventory changes or receipts. The implemented privacy guarantee covers quote discovery and the public envelope; it does not claim that an executed counterparty can never infer the fill quantity. If the PRD intends that stronger guarantee, it needs an explicitly reviewed aggregation/delayed-accounting construction. Do not hide this distinction behind the word “blind.”

Shared note/nullifier/eligibility state must remain in the core vault. A separate contract cannot simply mint claims against core-held coins. Do not assume shielded cross-contract composition is available; validate the pinned ledger's capabilities before designing a split contract.

## Economics and default rules to pin down

- Express the Tier 2 execution charge as a distinct bounded fee policy. Do not silently reuse Tier 1's per-side fee.
- Decide whether the commitment fee is credited on execution, forfeited on voluntary cancellation/expiry, and refunded on protocol failure. Encode these decisions in the same lifecycle that enforces inventory conservation.
- Reserve bond capacity per outstanding obligation. A single registered bond reference must not back unlimited concurrent exposure.
- Silence alone does not prove maker misconduct: taker, relay or matcher censorship can also prevent execution. Prefer fully funded executable quotes. Any timeout-based slash needs a reviewed attribution and liveness model.
- Pause/removal must stop new obligations while keeping existing claims/refunds recoverable. Revocation behavior must have an explicit, reviewed compliance/recovery policy.
- Persist quote revisions and submissions. In-memory ordering and idempotency are not sufficient for financial obligations.

## Completion gate

Positive: onboard a maker and taker, fund reservations and the request fee, select a non-midpoint signed quote, execute into the vault, recover all output notes and fees, and withdraw the resulting assets using real proofs.

Negative: wrong owner/key/venue/pair/bucket/size/revision, forged or expired signature, missing fee, insufficient or reused bond/inventory, revoked account, limit violation, quote/request replay, duplicate winner, incorrect fee rounding, conservation failure, early refund, redirected refund, forged slash evidence, and repeated slash/refund.

Privacy: inspect both ledger and public operation transcripts across request, selection, execution and expiry. Assert no private direction, exact size, limit, owner-opening material, note blinding factor or salt is exposed except for the specifically documented custody/journal boundaries. Also test recovery after each process and chain-submission failure boundary.

Deployment: generate full keys, record circuit costs/artifact hashes, demonstrate that the deployment fits the ledger transaction limit, run the complete devnet lifecycle, and obtain independent review. The module's successful compilation and quote tests do not satisfy this gate.
