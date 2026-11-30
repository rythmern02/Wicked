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
| Institutional application | Local branded SDK showcase with order preview, compiled-contract lifecycle, audit, withdrawal and blind quote discovery | Production wallet integration, audit portal, HSM/MPC integration and authenticated/durable service deployment remain unfinished |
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

1. Contract coin custody makes perimeter asset/value movements visible. Standard clips are a mitigation, not a privacy proof.
2. Asset lookups, expiry checks, circuit identities, admission tags and journal updates are observable. Tests now also examine public operation transcripts for high-entropy note/order/price-opening secrets; checking only final ledger fields is insufficient.
3. Both journal owner tags update in one settlement. An observer can link the two pseudonymous participants and their activity to the public admission set. Legal identity is not stored, but “no participant or counterparty linkage” is not an achieved guarantee.
4. The matcher/prover sees the supplied witness material. A local proof server does not remove the matcher's knowledge. TEE/split proving remain future work.
5. `verifyCompleteness` is a disclosed-log hash-chain verification, **not a zero-knowledge proof**. It authenticates a complete ordered settlement history from the empty head. Deposits and withdrawals are not currently included in that journal. It does not yet prove completeness of an arbitrary asset/time subset without revealing the intervening history.
6. Audit envelopes are encrypted for an exact chosen scope. An arbitrary new range key does not automatically decrypt previously sealed envelopes under another scope. A durable master-encrypted record store and controlled export workflow are still needed.
7. Trade records and treasury receipt secrets are currently client/prover material. No durable encrypted event/outbox delivery service is wired into settlement. Successful settlement alone is not proof of recoverable accounting data.

## Recommended build order

1. **Finish the Tier 1 execution lifecycle.** Enforce commit/reveal/settle deadlines, define the behavior of oracle renewal/market closure and governance during an epoch, persist the matcher state and authenticated record outbox, and add restart/idempotency/concurrent-submission tests. Fix multi-coin withdrawal liveness and extend real-proof governance/key-rotation coverage in the devnet suite.
2. **Implement funded RFQ execution.** Follow `RFQ_DESIGN.md`: reserve maker inventory and bonds, escrow the taker fee, settle at the maker-signed price into this vault, and prove every refund/default path. An oracle-midpoint trade is not RFQ execution. Recheck verifier budget, public transcripts and real proofs after introducing any entry point.
3. **Finish disclosure and privacy.** Define authentic range anchors and a reviewed scoped completeness construction, resolve public journal participant linkage, cover deposits/withdrawals in authenticated accounting, and implement encrypted recovery and an audit export workflow. Do not describe a hash-chain export as a ZK completeness proof.
4. **Operationalize P2.** Integrate a licensed/live feed with source timestamps, persistent signing state and HSM interfaces; exercise a reproducible Preview/Preprod deployment and service failure recovery. Keep NightMode disconnected.
5. **Freeze and audit.** Generate `npm run release:evidence`, capture test results and circuit costs for that exact source/artifact set, complete an external circuit/protocol review, fix findings, re-audit changes, and decide upgrade-key custody before mainnet.
6. **Integrate Tier 3 when its dependency gate clears.** Verify venue/bridge capabilities first, then implement authenticated aggregate receipts, finality, retries and failure refunds. The mock cannot establish these properties.

## Verification

| PRD criterion | Evidence and current qualification |
|---|---|
| A1: compile and generate ZK keys | Full pinned-toolchain build; seven core provable circuits |
| A2: two institutions trade end to end | Simulator lifecycle and real-proof devnet lifecycle |
| A3: no secret reaches public state | High-entropy secrets have ledger/transcript assertions; broader unlinkability is not achieved because custody and journals are observable |
| A4: negative test for every guard | Expanded adversarial coverage; this is not an independently verified exhaustive guard inventory |
| A5: forged price/expired credential/sanctioned account | Simulator rejection tests |
| A6: double-spend and replay rejection | Simulator rejection tests and note-spend checks |
| A7: scoped key opens only its window | Exact-scope envelopes tested; arbitrary range export/recovery workflow remains unfinished |
| A8: detect an omitted transaction | Whole-settlement-history journal checks; scoped ZK completeness and deposit/withdrawal accounting remain unfinished |
| A9: mock adapter without core changes | Independent bundler/mock suite; no live routing |
| A10: security checklist sign-off | **Not complete**; external review and operational/engineering gates remain open |

- Baseline: 51 simulator tests passed before modifications.
- Current: 89 simulator tests across eight suites passed; TypeScript checking passed.
- Full Compact builds generate seven core circuit key pairs; the RFQ module contributes pure helpers and no additional provable entry point.
- Final devnet verification: **10/10 tests passed** against the optimized full-key build in 458.95 seconds. This includes deployment, registration, onboarding, deposits, epoch opening, sealed orders, atomic settlement, public-state privacy assertions, authenticated cancellation and withdrawal with preserved change. The settlement test took 65.5 seconds end to end. Compilation/test commands are serialized; regenerating keys invalidates the artifact set for a deployment.
- Artifact-lock rejection and missing-prover-key preflight were manually verified. The optimized settlement key is approximately 188 MiB; a Docker memory snapshot during the final settlement stage was 3.546 GiB of 7.653 GiB available. That snapshot is not a peak-memory benchmark.
- The devnet is shut down with `npm run env:down` after verification; retain full artifacts for review.
- `npm run release:evidence` inventories source and full generated artifacts. Its JSON is evidence of file identity, not evidence that tests or an audit passed.

Mainnet readiness remains **blocked**. This status does not depend on an assumption that an external audit or NightMode integration has occurred.

## Local showcase and demo

`npm run dev` serves the lightweight interface and Node SDK bridge at `http://127.0.0.1:5173`. It executes actual SDK cryptography and the compiled in-memory simulator with synthetic identities/assets; no chain transaction or proof is submitted. UI HTTP and browser checks cover preview, settlement, five output notes, audit decryption/completeness/omission detection, withdrawal, RFQ signatures, stale-preview protection and 375/768/1600px layouts. `npm run build:web` produces the static interface; its SDK API still requires the Node bridge. Historical deployment metadata is explicitly qualified in `deployments/local.json`. The updated simulator flow accepts a lot count while preserving all default protocol regression behavior.

## Vercel build compatibility

`npm run build` and `vercel.json` target a static interface preview in `dist/web`. Public documentation and historical metadata are emitted with the UI, and production mode disables SDK actions while explaining the absent backend. The interactive simulator API remains local-only; it needs a separate deployable API and isolated durable session design before full serverless hosting. Generated Compact artifacts, proving keys and the compiler are not required by this frontend build.
