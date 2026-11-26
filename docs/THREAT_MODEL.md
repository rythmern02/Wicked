# Wicked — threat model and pre-deployment checklist

Read this before changing a circuit. This is an internal engineering checklist, not an independent security audit. [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) records unresolved engineering, privacy and release gates.

The structure follows Midnight's official pre-deployment security checklist, with Wicked's specific answer under each item and a pointer to the test that holds the line.

---

## 1. The two rules that dominate

**Compiling and passing tests prove nothing about privacy.** Every leaky version of a contract compiles and passes its happy-path tests. The only evidence is reading the public ledger back and asserting on it, which [`test/sim/privacy.sim.test.ts`](../test/sim/privacy.sim.test.ts) does with one assertion per "never on chain" claim.

**A witness you do not constrain is a value the prover chooses.** Every witness in `wicked.compact` is signature-checked, re-derived from a commitment, or proven against a Merkle root before it is used for anything. [`test/sim/guards.sim.test.ts`](../test/sim/guards.sim.test.ts) lies to each one on purpose.

---

## 2. What is public, stated plainly

Nothing here is hedged. If it is in this column, assume an adversary has it.

### Private — never reaches the ledger in any form

Order side, size and limit price · note amounts, owners and blinding factors · compliance credentials, jurisdiction, accreditation tier, any PII · trader identity · which notes a settlement consumed · the executed price of any individual trade.

### Public — unavoidably, and by design

| What | Why it is public | What it actually reveals |
|---|---|---|
| Note commitments, nullifiers, Merkle roots | The ledger is the anti-double-spend record | Opaque 32-byte hashes. Nothing without the blinding factor |
| Which circuit was called | The indexer exposes every entry point | Operation type and timing; custody and journals reveal the additional information listed below |
| Registered assets, fee rate, oracle/issuer/admin keys, epoch counter | Venue parameters; everyone needs them | Nothing about any participant |
| Treasury owner tag | Destination for blinded fee notes | Fee recipient, but no public fee amount or running total; differences of public totals would reveal individual fees |
| **Contract shielded coin holdings** | Any contract custodying Zswap coins has visible holdings | **Deposit and withdrawal amounts are observable at the perimeter.** A property of the chain, not something we can engineer away. Mitigated by depositing in standardised clip sizes, which makes the deposit stream close to indistinguishable |
| **The eligibility allow-list** | It is an on-chain Merkle tree of account tags | How many institutions are admitted, and the ability to test a guessed tag. Tags are high-entropy hashes, so guessing is impractical, and no tag reveals a jurisdiction, tier or identity |
| **Per-account audit journal heads** | They are what makes the completeness proof unforgeable | *That* a given account settled, and when. Not the asset, side, size or price; both updated tags are in the same transaction, so the pseudonymous counterparty pair is linkable |

The last two are real costs, taken knowingly. Breaking the journal timing link needs a per-epoch pseudonym derived from a secret journal key, plus a mandatory per-epoch update so an account cannot evade the journal by never writing to it — a v1.1 change, not a v1 one.

---

## 3. Attacks and mitigations

| Attack | Mitigation | Test |
|---|---|---|
| **Forged price** | Attestation verified in-circuit with `jubjubSchnorrVerify` against the registered oracle key | `rejects a price nobody registered signed` |
| **Tampered midpoint** | The midpoint is inside the signed digest | `rejects a tampered midpoint` |
| **Stale price replay** | `blockTimeLt` on the attestation expiry; binding to `epochNo` | `rejects an expired attestation`, `rejects an attestation for another epoch` |
| **Weekend / after-hours arbitrage** | `marketClosed` flips the matching rule: the contract stops honouring a stale midpoint and requires explicit counterparty limit-price overlap | `refuses a stale midpoint once the underlying market is closed` |
| **Forged credential** | Verified in-circuit against the registered issuer key | `rejects a credential the issuer did not sign` |
| **Restricted jurisdiction / sanctioned account** | Issuer-signed `venueEligible` bit, asserted pre-deposit so illicit funds never enter the anonymity set | `rejects an account the issuer marked ineligible`, `rejects a sanctioned account` |
| **Expired credential** | `blockTimeLt` on the credential expiry | `rejects an expired credential` |
| **Credential as a generic venue pass** | The credential's `accountTag` must equal the owner tag of the note being moved | `rejects a credential issued to a different account` |
| **Duplicate eligibility admission** | A unique live tag/index registry prevents a second leaf from surviving revocation | `prevents duplicate eligibility leaves` |
| **Unauthorised cancellation** | Signature, owner-bound salted authority and private order opening | `rejects cancellation by another key` |
| **Midpoint substitution** | Salted epoch commitment checked against fresh signed attestation | `rejects a second genuinely signed midpoint` |
| **Per-trade fee inference** | Fees mint blinded treasury notes rather than updating a public counter | `mints a private treasury note` |
| **Falsified disclosed economics** | Journal v2 hashes the complete authenticated trade record | `rejects a disclosure with its price altered` |
| **Revoked account still trading** | `HistoricMerkleTree` + `resetHistory()` on revoke burns every prior root | `stops a revoked account immediately` |
| **Double-spend of a note** | Nullifier recomputed in-circuit from (commitment, r), so exactly one value is producible per note; membership asserted false before insert | `rejects a double-spend even when the order is live again` |
| **Replayed settlement intent** | Intent binds (orderCommitment, nullifier, outputs, price, epoch); settled orders are retired | `rejects the same settlement replayed`, and the double-spend test |
| **Forged settlement authorisation** | Both intents verified against the traders' registered keys | `rejects a forged settlement authorisation` |
| **Lying fee witness** | Witness-assisted division constrained so only the floor satisfies it | `rejects a witness that lies about the protocol fee` |
| **Value creation** | Output amounts are computed by the circuit, never taken from the prover | `conserves value exactly, net of the protocol fee` |
| **Trading against yourself** | Owner tags asserted distinct | `rejects a trader matching against themselves` |
| **Unauthorised governance** | `requireAdmin` gates the single `govern` dispatch, hashing the caller's secret in-circuit; `ownPublicKey()` is never used to authenticate | `rejects governance from anyone but the admin` |
| **Admin lockout** | Rotation to the zero tag refused | `refuses to rotate the admin to the zero tag` |
| **Fee extraction by the admin** | Hard 500 bps cap, enforced in the constructor and the setter | `refuses a fee rate above the hard cap` |
| **Vault entry overwrite** | `!vault.member(nonce)` asserted before `insertCoin` — a same-nonce, different-value coin is a *different* coin to Zswap and would strand the one already there | `rejects a deposit that would overwrite a vault entry` |
| **Withdrawal by someone who knows `r`** | Withdrawal is Schnorr-gated under the note's owner key | `rejects a withdrawal the note owner did not sign` |
| **Accidental burn** | Withdrawal to the zero key refused | `refuses to withdraw to the zero key` |
| **Coin-nonce linkage** | Deposits use fresh uniformly random nonces, never wallet coin nonces | `freshDepositCoin`, enforced in the SDK |
| **Order-size inference via external venues** | Tier 3 aggregates multiple users' net flow into randomised, time-bucketed omnibus bundles, and refuses rather than degrading below `minParticipants` | `refuses to bundle too few participants` |
| **Auditor key misuse** | One-way HMAC ladder; an audit key is read-only and window-bound by construction | `never lets an auditor key reach the spending key`, `opens exactly its own window` |
| **Omitted trade in an audit** | On-chain hash chain advanced by the contract, not the client | `detects an omitted trade`, `detects a reordered or altered log` |
| **Proof server sees witnesses in clear** | Local proof server on `localhost:6300` is the default and the only supported configuration | Operational |

---

## 4. The matcher: what it can and cannot do

The matcher is the one privileged off-chain component, so its powers are worth stating exactly.

**It cannot:** forge a settlement (both intents are signed under the traders' keys) · choose a price (execution is at the signed oracle midpoint, so there is no discretion to sell) · hold funds (output notes are committed to the traders' own tags) · spend a user's note (knowing the blinding factor is not spending authority) · front-run within an epoch (orders are sealed until the reveal deadline, by which time the price is fixed).

**It can:** observe the revealed orders of an epoch, exactly as every dark pool operator observes its book, and the blinding factors of the notes involved. So it can infer aggregate direction across epochs.

**Mitigations, in deployment order:** run the matcher in a TEE; permit self-matching so a trader can prove their own pair; then the ledger 9 `claimContractCall` split-prover path, where each party proves their own half against a shared communication commitment and the matcher's visibility disappears entirely. The settlement circuit is already factored as a single-leg function so that last step is a refactor, not a rewrite.

---

## 5. Pre-deployment checklist

| Item | Status |
|---|---|
| Assert every assumption about witness data | **Internal coverage** — guard, hardening and service regression suites; independent coverage review remains open |
| Validate inputs before computing | **Done** — bounds, non-zero and state preconditions asserted before arithmetic |
| Test with a malicious private state | **Done** — forged signatures, tampered prices, lying fee witness, stolen credentials |
| Audit every `disclose()` | **Internal review only** — inspect operation transcripts as well as final state. Perimeter amounts, expiry checks, asset lookups and journal account tags are public; secret material has targeted regression coverage |
| Check domain separators | **Done** — `note`, `nf`, `owner`, `order`, `intent`, `wdrw`, `px`, `cred`, `journal`, `admin` are all distinct and versioned; no commitment shares a domain with its nullifier. Byte lengths are compiler-checked, so a typo is a build error |
| Store only durable hashes | **Done** — `persistentHash` / `persistentCommit` for everything on the ledger; `transientHash` for signing digests and private audit-salt derivation; the latter value is retained in encrypted receipts, while ledger journal hashes use `persistentHash` |
| Bound state growth | **Partial by design** — orders are epoch-scoped and retired; the nullifier set is append-only because it must be. Documented in §2 |
| Confirm error messages leak nothing | **Done** — every assert message is a static string naming the rule, never a value |
| Provide a key-recovery path | **Done** — admin, oracle and issuer keys are all rotatable; none is `sealed` |
| Decide where you prove | **Done** — local proof server only |
| Decide viewing-key handling | **Done** — view keys never leave the client; only scoped, one-way-derived audit keys are exported |
| Decide upgrade-key custody | **Open** — deploy with a maintenance authority split across independent parties. Recompiling changes verifier keys, so this must be decided *before* the first mainnet deployment |
| External review | **Open** — required before mainnet. No amount of self-testing replaces it |

External review and upgrade-key custody are external release gates. Additional engineering gates remain open: auction phase enforcement, funded RFQ execution, durable encrypted record recovery, scoped completeness and journal-linkage privacy. The status document is the current release checklist.

---

## 6. Non-security risks worth naming

**Regulatory posture.** A non-custodial dark pool with a mandatory compliance gate is a novel structure. The gate is pre-deposit and not optional, which is the right design, but legal review is a gate on mainnet launch.

**Verifier key immutability.** Recompiling a contract changes its verifier keys even when the source has not changed. Deploy with a maintenance authority from day one, pin the toolchain in `toolchain.json`, and never bump it for a single contract — version changes are a repo-wide pass.

**Every branch of a circuit executes.** A Compact conditional decides which ledger writes land, not which arithmetic runs. So a value passed for one `govern` action is still fed to the other branches' computations.

Wicked hit this for real: `constructJubjubPoint(x, y)` lives in the key-rotation branches, and passing `0, 0` for actions that rotate nothing made the proof server refuse the whole transaction with `BadInput("Cannot build a Jubjub point from (-, -)")` — naming no circuit and no field. The JavaScript runtime accepts `(0, 0)` quite happily, so this surfaces only at proving time against a real proof server. The SDK now passes the curve generator, which is a valid point, is constructed and discarded on every non-rotation call, and never reaches the ledger.

The general rule, for anyone extending `govern`: **a dispatch parameter's default must be valid for every branch, not just the one it belongs to.**

**Deploy transaction size is a hard ledger 9 limit.** A deploy carries one verifier key per exported circuit, and ledger 9 refuses a transaction past a fixed size: Wicked's first devnet deploy, with sixteen exported circuits, was rejected outright by the node with `Invalid Transaction: Transaction would exhaust the block limits`. There is no workaround short of a runtime upgrade — the related node issue on the 1,024-node transaction limit is open and unfixed.

Measured on the devnet: **eight exported circuits deploy in about 19 seconds; sixteen are refused.** Wicked therefore ships seven provable circuits, with the whole admin surface folded into a single `govern` dispatch. Treat the count as a budget. Before adding an exported circuit, check the deploy still lands, and prefer extending `govern` to adding a new entry point.

**Settlement circuit size.** The former ~188 MB key measurement predates journal v2 and shielded treasury receipts. Measure the current `settleMatch.prover` after full compilation; `npm run release:evidence` records exact artifact sizes and hashes. Pairwise settlement keeps cost constant in book depth, but key size, proof cost and deployment fit remain release measurements.
