# Wicked — code-backed development status

Reviewed 2026-11-30 against `PRD.md`, `IMPLEMENTATION_PLAN.md`, the Compact sources, SDK, services, and tests. This is a protocol development workspace, not a mainnet release. No Git metadata is present in this workspace, so release evidence identifies files by SHA-256.

## Where the code stands

| Product surface | Actual implementation | Remaining acceptance gate |
|---|---|---|
| Shielded vault | Native coin custody, note membership, signature-authorized withdrawal, nullifiers, pause control | Fragmented-coin withdrawal handling, capacity planning |
| Compliance | Signed credentials, historic allow-list roots, immediate history reset on revocation, unique live admission per account | Operational issuer persistence, continuous screening, custody/recovery procedures |
| Tier 1 settlement | Pairwise settlement, owner-signed intents, price/limit checks, computed conservation, actual registered lot sizes | Enforce auction phases/deadlines; production matcher service and durable recovery |
| Epoch pricing | Signed fresh oracle attestations and a salted commitment to the epoch's asset/midpoint | Real feed adapter, feed timestamps/staleness policy, persisted price snapshot and renewal workflow |
| Fees | A fifth, blinded output note owned by the configured treasury; ordinary owner-authorized withdrawal | Durable encrypted delivery of treasury receipts; production fee operations |
| Disclosure | AES-GCM record envelopes and versioned journals authenticating every disclosed trade field | Scope/window completeness construction, durable record delivery, recovery and independent review |
| Tier 2 Blind RFQ | Compiled commitment/digest primitives and SDK quote discovery/selection with two-sided quotes | **No on-chain fee escrow, inventory reservation, bond/slashing, or RFQ execution yet** |
| Tier 3 | Adapter interface, validated bundler and deterministic mock | NightMode integration remains gated; custody, bridge and receipt proofs need an implementation |
| Institutional application | SDK and simulator/devnet workflows | No end-user application, audit portal, HSM/MPC integration, or production service deployment |
| Mainnet | Not released | Resolve engineering gates, independent circuit audit, maintenance authority custody and legal sign-off |

## Changes made in this pass

- Cancellation is authenticated under the submitting trader's key. Submission proves that the sealed order opens to that account, preventing another eligible account from reserving a copied public commitment.
- Epoch advancement verifies the next epoch number and commits its asset/midpoint with a private salt. A different genuinely signed midpoint cannot be substituted later. Fresh attestations may update expiry and market status, but must preserve the fixed midpoint.
- Rollover clears unmatched orders and their cancellation authorities. Nullifiers remain permanent.
- Registered asset backing and lot sizes cannot be overwritten. Settlement transfers `lots × lotSize` equity minor units and rejects a disabled quote asset.
- Duplicate admissions are rejected. Revocation updates the live admission indexes and resets root history; readmission appends a new leaf.
- Public fee totals were removed. Observers could subtract successive totals to recover each settlement's fee. Fees now create an ordinary shielded treasury note, including a zero-valued note for constant output shape when rounding produces zero. Prover private state retains the last receipt blinding factor and advances to fresh randomness for the next call.
- Journal v2 authenticates the input note commitment, nullifier, asset, side, lots, price and epoch. Its record commitment is blinded with a domain-separated one-way derivative of the consumed note’s private randomness to prevent dictionary attacks against low-entropy economic fields. The auditor receives the derived salt inside the encrypted export; it does not reveal the note’s own blinding factor. Previously a log could retain the right nullifier while falsifying the economic fields and still pass verification.
- Audit scope validation rejects reversed/overflowing windows and refuses encryption of out-of-scope records.
- Matcher scheduling does not reuse an input note within a batch, rejects invalid sides/fee ranges and skips expired orders. The chain remains the settlement authority.
- Omnibus grouping rejects mixed assets, counts distinct nonzero account residuals, validates configuration, and uses cryptographic randomness. The participant identifiers must come from an authenticated upstream service; arbitrary strings are not proof of independent institutions. The mock enforces release time, idempotency and receipt integrity.
- RFQ discovery keeps direction, exact lots, limit, owner and salt out of the maker request. Quotes bind the venue, request, pair, bucket, bond reference, price, expiry and revision. Maker policy and a bond reference do **not** prove that inventory or a bond is escrowed.
- The audit salt uses a native in-circuit one-way derivation; its resulting field value is stored in the encrypted receipt and included in the durable persistent record hash. An additional SHA-based derivation doubled the settlement key to about 376 MiB and triggered an OOM kill in the 8 GB Docker VM. The native derivation restored the key to about 188 MiB. Preserve the derived receipt value for later audit replay rather than recomputing it with an upgraded compiler/runtime.
- Proof-server verbose request logging is now opt-in, so routine failures do not dump large private proving payloads into logs.
- Compilation and the supported devnet command share an artifact lock. Devnet tests refuse to start without full proving artifacts. Fast compilation replaces full artifacts, so run a full compile again before devnet tests.

These are breaking changes to ledger layout, constructor arguments, witnesses and journal encoding. Existing deployed instances are not migrated by recompiling. The constructor now requires a nonzero treasury owner tag; submitted orders require their private opening; cancellation requires key coordinates, the private order salt and a staged signature. Audit record v2 includes an explicit version and private audit salt. Journal v1 exports must not be interpreted as v2.

## Privacy and disclosure limits
