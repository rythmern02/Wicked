<p align="center">
  <img src="assets/wicked-logo.svg" alt="Wicked" width="320" />
</p>

<p align="center"><strong>Private execution. Verifiable rules. Built on Midnight.</strong></p>
<p align="center">Engineering preview · Compact 0.36.1 · Ledger 9 · TypeScript SDK</p>

![Move size in silence](assets/wicked-banner.svg)

Wicked is an institutional execution protocol and selective-disclosure vault on Midnight. It combines a shielded note system, eligibility proofs, signed price attestations and two-party settlement. A match consumes two notes and creates four trader notes plus a blinded treasury fee note. The backing coins stay in the vault.

**Try the local showcase:** `npm run dev`, then open **[127.0.0.1:5173](http://127.0.0.1:5173)**. It runs real SDK cryptography and the compiled contract in an in-memory simulator. It does not connect a funded wallet, generate proofs, submit transactions, or fetch live prices.

> **Release status:** this is a development protocol, not a mainnet release. Tier 2 has blind quote discovery; its funded execution is unfinished. Tier 3 is gated on NightMode. Scoped ZK completeness, production recovery, auction phase enforcement and independent circuit review remain open. See the [code-backed development status](docs/DEVELOPMENT_STATUS.md).

[Quick start](#quick-start) · [Showcase](#local-showcase) · [SDK guide](#sdk-guide) · [Contracts](#contracts-and-deployments) · [Verification](#verification) · [Security](#security-and-privacy) · [Architecture](#architecture)

## What Wicked implements

| Component | Behavior | Status |
|---|---|---|
| Shielded vault | Native shielded coin custody, note commitments, membership proofs and authorized withdrawals | Simulator and real-proof devnet verified |
| Eligibility | Issuer-signed credentials, live allow-list, unique admission, immediate revocation | Implemented; production screening operations pending |
| Tier 1 | Complementary whole-lot orders settle atomically at the fixed, signed midpoint | Implemented; auction phase/deadline enforcement pending |
| Treasury | Fees become blinded notes, avoiding public fee-counter differences | Implemented; durable receipt delivery pending |
| Audit exports | Exact-scope AES-GCM records and journals binding trade economics | Implemented; scoped ZK completeness remains a target |
| Tier 2 | Salted blind requests, signed two-sided quotes, maker policy, revisions and local selection | Discovery only; no escrow, slashing or RFQ execution |
| Tier 3 | Independent adapter interface, aggregation logic and mock | No live routing; NightMode-gated |
| Web showcase | SDK order previews, compiled-contract lifecycle, audit, withdrawal and RFQ discovery | Local demonstration; synthetic identities and assets |

## Quick start

### Prerequisites

- Node.js **22.12 or later** and npm.
- The pinned Compact compiler **0.36.1**, available through `.tools/compact`.
- Docker only for the real-proof local devnet. The showcase and simulator do not need Docker.

Install workspace dependencies:

```bash
npm ci
```

Install the official [Compact toolchain](https://docs.midnight.network/compact) and place its devtools executable at `.tools/compact`. Select the compiler version pinned in [toolchain.json](toolchain.json):

```bash
./.tools/compact update 0.36.1
./.tools/compact compile --version
```

Generate the JavaScript bindings used by the SDK and simulator, then launch:

```bash
npm run compile:fast
npm run dev
```

Open **http://127.0.0.1:5173**. Stop the web server with `Ctrl+C`.

**Important:** fast compilation replaces full generated artifacts and removes proving keys. Before any real-proof devnet run, run `npm run compile` again. Compilation and the supported devnet command share an artifact lock to prevent mixing artifact versions.

## Local showcase

A narrated, captioned product walkthrough and its reproducible capture/render sources are documented in [scripts/demo/README.md](scripts/demo/README.md). Local output: `out/demo/wicked-demo.mp4`.

The interface uses the installed Vite toolchain, plain browser JavaScript and CSS, and a local TypeScript SDK bridge. No additional frontend runtime, hosted database, external fonts or paid generation service is needed.

| Action | What actually runs |
|---|---|
| Seal & preview | `createOrder`, `createNote`, `settlementAmounts`, `buildLeg`; a real local Schnorr signature |
| Settlement simulation | Reference issuer/oracle services, eligibility, deposits, orders, matcher and compiled `settleMatch` |
| Vault inspection | Four trader output commitments and the actual treasury note commitment |
| Audit verification | `deriveAuditKey`, `sealRecord`, `openRecord`, `verifyCompleteness`; omission detection |
| Withdrawal | Owner signature, note membership, spent-marker insertion and vault change in the compiled simulator |
| Blind quotes | `createBlindRfq`, `signRfqQuote`, `BlindRfqBook`; two synthetic makers, no funded fill |
| Developer kit | SDK example and historical deployment metadata |

Every settlement starts a fresh synthetic scenario with 1,000 equity units and 500,000 quote units. Quantities are limited to 1–1,000 whole lots. The midpoint is an illustrative **100 whole USDG units per lot**; it is not an exchange quote or a stablecoin decimal configuration. Session results are ephemeral and not spendable assets.

Spending keys, viewing keys, note randomness and credentials remain in the local Node process. Only the explicitly selected public/demo results cross the showcase API. This is an unauthenticated local development bridge, **not a production custody backend**. Do not bind it to a public interface or put real keys into it.

```bash
npm run dev        # Local UI + SDK API, 127.0.0.1:5173
npm run build      # Build the static interface into dist/web
npm run build:web  # Alias for npm run build
```

The static build contains the UI only. Its `/api/*` operations require the local Node bridge; static hosting alone does not provide SDK execution. For production, implement an authenticated backend and client-owned signing/custody before connecting funds.

## Deploy to Vercel — interface preview only

The repository includes `vercel.json`. Import the **repository root** with these settings:

| Setting | Value |
|---|---|
| Framework | Vite |
| Root directory | Repository root (`.`), not `web/` |
| Install command | `npm ci` |
| Build command | `npm run build` |
| Output directory | `dist/web` |
| Environment variables | None required for the interface preview |

The build does not require Compact, Docker, generated bindings or proving keys. It emits the interface, logo assets, public README and historical deployment metadata. `.vercelignore` excludes local databases, logs, media output, secrets, tool binaries and generated contract artifacts from CLI uploads.

**This deploys an interface preview, not the interactive SDK backend.** Production builds label this mode and disable SDK action buttons rather than calling missing `/api/*` endpoints. Navigation, branding, documentation and historical metadata remain available. `npm run dev` retains the complete local simulator workflow.

The current API is implemented in Vite's `configureServer` hook and stores its synthetic scenario in process memory. It is not a Vercel Function. To run the full demo online, extract an API handler, package the required compiled runtime without proving keys, and implement isolated session state that survives serverless instance changes. Add authentication, resource limits and deployment-origin handling; do not publicly expose the current local development bridge. No backend or Vercel deployment has been provisioned by this configuration change.

Reference: [Vercel's Vite guide](https://vercel.com/docs/frameworks/frontend/vite) and [project configuration](https://vercel.com/docs/project-configuration/vercel-json).

## SDK guide

### Workspace integration

`@wicked/sdk` is a **private npm workspace package**, not a published npm dependency. Run `npm ci` at the repository root and import it from TypeScript in this workspace. Generated bindings under `contracts/managed/` must exist first.

```ts
import {
  createAccount, createNote, createOrder,
  settlementAmounts, buildLeg, toHex, BUY,
} from '@wicked/sdk';
```

The current facade imports Node-based contract tooling. The web showcase therefore uses a server-side SDK bridge; it does not ship spending keys or the Node SDK facade to browsers. A standalone browser SDK bundle is not provided.

### 1. Create an identity

```ts
import { createAccount, adminTagOf } from '@wicked/sdk';

const account = createAccount();
const ownerTag = account.ownerTag;          // Public pseudonymous ownership tag
const adminTag = adminTagOf(account.localSecret);
```

An account has separate spending, viewing and local administration material. The spending key signs intents and withdrawals. The viewing key derives read-only audit keys. Production HSM/MPC custody and recovery are integration work; `createAccount()` generates an in-memory development account.

Never log or export `account.spend.sk`, `account.viewKey`, `account.localSecret`, note `r` values or order salts. Persist secret material securely before using funded deployments.

### 2. Construct notes and sealed orders

```ts
import { bytes32FromString, createNote, createOrder, BUY } from '@wicked/sdk';

const equity = bytes32FromString('tNVDA');
const quote = bytes32FromString('USDG');
const input = createNote(quote, 500_000n, account.ownerTag);
const order = createOrder({
  side: BUY,
  assetId: equity,
  lots: 100n,
  limitPrice: 105n,
  expiry: BigInt(Math.floor(Date.now() / 1000)) + 3600n,
  owner: account.ownerTag,
});
```

A note object is an opening and commitment, **not a funded balance**. It becomes spendable only after a valid deposit/settlement places its commitment into the contract tree. Asset IDs are protocol identifiers; actual native token colors come from the issuing contract and must not be fabricated from a label.

Orders use fresh salts. Submission supplies the private opening and an eligible credential; the public order map stores its commitment and epoch. Settlement reopens the commitment and verifies the note owner's signature.

### 3. Compute exact economics and sign a settlement leg

```ts
import { settlementAmounts, buildLeg, nullifierOf, toHex } from '@wicked/sdk';

const amounts = settlementAmounts(100n, 100n, 6n);
// notional: 10_000n; fee per side: 6n
// sellerTake: 9_994n; buyerGive: 10_006n

const leg = buildLeg(account, {
  order,
  inputNote: input,
  takeAsset: equity,
  takeAmount: 100n,             // lots × registered lotSize (1 in this example)
  giveAmount: amounts.buyerGive,
  price: 100n,
  epochNo: 1n,
});

console.log(toHex(order.commitment));
console.log(toHex(nullifierOf(input)));
// Keep leg.proceedsNote and leg.changeNote private and recoverable.
```

Prices and amounts are integers. The price is quote minor units **per lot**. Equity movement is `lots × registered lotSize`. Mirror the configured asset denomination; do not use JavaScript floating-point arithmetic for amounts.

The matcher receives the authorized leg material and membership/eligibility evidence, not spending keys. The chain verifies signatures, the fixed epoch price, limits, membership, nullifiers and conservation. SDK construction alone does not submit an order or transaction.

### 4. Stage witnesses and connect providers

```ts
import { createWickedPrivateState } from './contracts/witnesses.js';

const privateState = createWickedPrivateState(account.localSecret, {
  caller: credentialBundle,
  order, // Private opening used by submitOrder
});
```

A `CredentialBundle` contains a signed credential and its current eligibility path. A settlement stages both traders' `LegSecrets` plus a signed `PriceBundle`, including its private epoch binding salt. Membership proofs must root to a tree accepted by the deployed contract.

Use these authoritative integrations rather than reimplementing provider or transaction shapes:

- [contracts/witnesses.ts](contracts/witnesses.ts): private state and witness implementations.
- [src/providers.ts](src/providers.ts): Midnight.js 5 provider bundle and ledger decoding.
- [src/wallet.ts](src/wallet.ts): devnet wallet balancing/signing/finalization.
- [test/e2e/wicked.e2e.test.ts](test/e2e/wicked.e2e.test.ts): full deployment and actual `submitCallTx` lifecycle.
- [packages/matcher](packages/matcher/src/index.ts): pairing complementary signed intents.

The fee payer is distinct from the trading identity. Credentials and owner signatures authorize value movement; a submitting wallet address does not replace them. Public journals nevertheless reveal account-tag participation.

### 5. Authorize cancellation and withdrawal

```ts
import { signCancellation, signWithdrawal } from '@wicked/sdk';

const cancelAuth = {
  signature: signCancellation(account, order.commitment, epochNo),
  salt: order.salt,
};
// Stage cancelAuth; call cancelOrder(commitment, account.spend.x, account.spend.y).

const withdrawalSignature = signWithdrawal(account, fundedNote, recipientBytes, epochNo);
// Stage withdrawAuth: { signature: withdrawalSignature, notePath }.
```

Withdrawals require an eligible owner, a valid note path and an adequately sized contract-held coin of the correct color. The circuit preserves the backing coin's change. Multi-coin withdrawal handling remains a development gate. Use fresh recipient addresses and the SDK's `freshDepositCoin` helper; never copy wallet coin nonces into deposits.

### 6. Create exact-scope audit exports

```ts
import {
  auditSaltOf, nullifierOf, deriveAuditKey,
  sealRecord, openRecord, verifyCompleteness,
  type TradeRecord,
} from '@wicked/sdk';

const scope = { epochStart: 1n, epochEnd: 10n, assetId: equity };
const record: TradeRecord = {
  epochNo: 1n, assetId: equity, side: BUY,
  lots: 100n, price: 100n,
  nullifier: nullifierOf(input), commitment: input.commitment,
  auditSalt: auditSaltOf(input),
};
const sealed = await sealRecord(account.viewKey, scope, record);
const auditKey = await deriveAuditKey(account.viewKey, scope);
const opened = await openRecord(auditKey, sealed);
const result = verifyCompleteness([record], actualOnChainJournalHead);
```

The derived salt protects the economic record without exposing the consumed note's own blinding factor. Retain the original derived value in the encrypted receipt for later replay. The auditor must compare against an authentic chain head and the actual ordered settlement log.

This is **disclosed-log hash-chain verification, not a scoped zero-knowledge completeness proof**. Exact-scope envelopes do not automatically support arbitrary range queries over records encrypted under other scopes. Deposits/withdrawals are not yet included in the settlement journal. Durable encrypted delivery, recovery and stronger scoped completeness remain open.

### 7. Discover blind RFQ quotes

```ts
import {
  createBlindRfq, signRfqQuote, BlindRfqBook,
  publicRfqRequest, randomBytes32, bytes32FromString,
} from '@wicked/sdk';

const now = BigInt(Math.floor(Date.now() / 1000));
const { request, opening } = createBlindRfq({
  venue: bytes32FromString('example-venue'),
  assetId: equity, quoteAssetId: quote,
  expiry: now + 60n, side: BUY, lots: 50n,
  limitPrice: 105n, owner: account.ownerTag,
}, now);
const bondId = randomBytes32(); // Discovery policy reference, not escrow
const book = new BlindRfqBook(request, [{
  owner: maker.ownerTag, vkX: maker.spend.x, vkY: maker.spend.y, bondId,
}], now);
const signed = signRfqQuote(maker, request, {
  bidPrice: 99n, askPrice: 101n, expiry: now + 30n, bondId,
}, now);
book.addQuote(signed, now);
const selected = book.select(opening, now);
const broadcast = publicRfqRequest(request);
```

Broadcast only `broadcast`, never the opening. The envelope includes the pair, bucket and protocol metadata; it excludes exact lots, direction, limit, owner and salt. The maker signs both sides for the bucket. The book checks approved keys/bond references, signatures, expiry, request context and monotonically increasing revisions.

**No funds move.** Bond references do not prove escrow. Inventory reservations, commitment fees, funded execution, refunds and slashing remain unimplemented. A maker also learns its own executed fill once settlement/accounting occurs; do not promise that counterparties can never infer their own fill quantity. See [RFQ execution design](docs/RFQ_DESIGN.md).

### 8. Build governance calls

```ts
import { govern } from '@wicked/sdk';

const registerArgs = govern.registerAsset(assetId, nativeTokenColor, 1n);
const pauseArgs = govern.setPaused(true);
const treasuryArgs = govern.setTreasuryOwner(treasuryOwnerTag);
// Pass the selected tuple as args to the admin-authorized govern circuit.
```

Governance covers registration, activation, eligibility, policy, key rotation, fees, pause and treasury ownership. Asset backing/lot sizes cannot be overwritten. Admission rejects duplicates; revocation clears the live admission and burns historic eligibility roots.

## Contracts and deployments

### Entry points

| Circuit | Responsibility |
|---|---|
| `govern` | Single administrative dispatch |
| `deposit` | Receive shielded backing and insert a position commitment |
| `withdraw` | Spend an authorized note and pay a shielded recipient |
| `submitOrder` | Verify the private opening and record sealed interest |
| `cancelOrder` | Verify salted cancellation authority and owner signature |
| `advanceEpoch` | Verify next-epoch attestation, fix its salted midpoint commitment and prune the book |
| `settleMatch` | Verify both parties and atomically update notes, nullifiers, journals and treasury |

Seven provable core circuits fit the tested local deployment budget. Verifier count and proving-key size are deployment constraints, not cosmetic implementation details. The optimized settlement proving key is approximately **188 MiB**. Recompilation changes verifier artifacts; existing deployments do not migrate automatically.

### Historical local deployment — November 30, 2026

These addresses were observed during the successful final local devnet run. The containers were removed afterward. They are **historical local test addresses**, not current public endpoints. A new devnet must be redeployed; never send assets to these addresses based on this table.

| Contract | Network | Observed address |
|---|---|---|
| Wicked core | Local `undeployed` | `7918b8101136fcf0b3dbfe76e01872d6a0bcf9f2ee87c5ba1a8f193d37c222bc` |
| Reference equity issuer | Local `undeployed` | `e5fc7b7e1527480cdc0bf0a43d5b17f5791789640824abd8dade69aaad2acb58` |
| Reference quote issuer | Local `undeployed` | `cd4e07e43bdeb7fc654e54d5dec3ffa47e41b551f9c14022687c84011a3f581a` |
| Preview / Preprod / Mainnet | — | No deployment claimed |

Machine-readable metadata: [deployments/local.json](deployments/local.json). Reference issuers mint **test assets**, not legally backed production equities or stablecoins. No public explorer link is available for this removed local chain.

## Verification

```bash
npm run verify           # Fast compile, TypeScript and simulator suites
npm run compile          # Full proving/verifying artifacts
npm run env:up           # Local node, indexer, proof server
npm run wait:dust        # Wait for spendable fee balance
npm run test:e2e         # Real proofs and transactions; several minutes
npm run env:down         # Stop/remove local containers
npm run release:evidence # Hash source and full artifacts for review
```

**Verified protocol baseline:** 89 simulator tests and 10 real-proof devnet tests passed on November 30, 2026, including settlement, authenticated cancellation and withdrawal with retained change. This is a recorded result, not a claim that an external audit passed or a perpetual CI badge. The showcase has separate HTTP/browser/build checks.

The simulator does not generate ZK proofs. The devnet suite does. Public-state and operation-transcript assertions are necessary because compilation alone says nothing about privacy. Tests sharing the payer wallet run serially.

The local proof server uses opt-in verbose logging; full proving requests can contain private witness material. A SHA-heavy audit-salt variant crossed a proving-size threshold and exhausted the 8 GB Docker VM. The retained implementation uses a native private derivation wrapped in durable journal hashing and restored the smaller proving-key tier.

## Security and privacy

Read [THREAT_MODEL.md](docs/THREAT_MODEL.md) before changing a circuit.

- **Perimeter visibility:** contract coin holdings make deposit/withdrawal amounts observable. Standard clips are a mitigation, not a proof of unlinkability.
- **Journal linkage:** both account tags update in one settlement, revealing pseudonymous participation and the pair. Legal identity is not stored, but participant unlinkability is not achieved.
- **Prover visibility:** the matcher/proof process sees supplied witness material. Spending keys remain separate; a local proof server does not make the matcher blind.
- **Permanent nullifiers:** spent markers cannot be pruned without enabling double-spends. Notes/eligibility trees also need capacity and migration planning.
- **Secret recovery:** production encrypted record delivery, HSM/MPC integration and recovery procedures are unfinished. The showcase keeps only temporary synthetic state.
- **Release gates:** auction phases, funded RFQ, disclosure hardening, production operations, upgrade-key custody, legal review and independent circuit/protocol review precede mainnet.

Do not use the demonstration server, fixture issuer or static price feed with real customer funds. There is no claim of independent audit, regulatory approval, production RWA backing or live external routing.

## Architecture

```mermaid
flowchart LR
  UI[Local showcase] --> Bridge[Local Node SDK bridge]
  Bridge --> SDK[Wicked SDK]
  SDK --> Sim[Compiled-contract simulator]
  SDK --> Providers[Midnight.js providers]
  Providers --> Chain[Midnight devnet]
  Issuer[Credential issuer] --> Core[Wicked core]
  Oracle[Price attestor] --> Core
  Matcher[Matcher + signed intents] --> Core
  Core --> Vault[Shielded coins + note tree]
  Core --> Journal[Authenticated journal heads]
```

The showcase uses the simulator branch. Real devnet transactions use the separate provider/wallet path. Tier 3 remains isolated behind its adapter and is not imported into core execution.

## Repository map

```text
assets/                  Original SVG logo, mark and README banner
web/                     Lightweight local showcase and static build config
scripts/showcase.ts      Local-only SDK HTTP bridge; synthetic lifecycle
contracts/               Core, notes, attestations, RFQ primitives, test issuer
contracts/managed/       Generated artifacts; never hand-edit
packages/sdk/            Accounts, notes, intents, fees, audit exports, RFQ, governance
packages/issuer/         Credential issuer
packages/attestor/       Signed midpoint service and fixture feed
packages/matcher/        Whole-lot pairing
packages/adapter/        Gated external-routing interface and mock
src/                     Devnet configuration, providers and wallet
test/sim/               Simulator harness and protocol regression suites
test/e2e/               Real-proof devnet lifecycle
deployments/            Explicitly qualified deployment metadata
docs/                   Requirements, implementation status, RFQ design, threat model
```

## Roadmap and contribution workflow

1. Enforce auction phases and deadlines; implement durable matcher and encrypted receipt recovery.
2. Finish funded RFQ inventory/bond reservations, fees, execution, refunds and attributable slashing.
3. Harden scoped completeness, full accounting and participant-linkage privacy.
4. Integrate production feeds, custody, operational recovery and Preview/Preprod deployment.
5. Freeze exact artifacts, obtain independent review, fix/review findings and establish upgrade-key custody.
6. Implement Tier 3 only after its external dependency gate clears.

Before submitting a change, run checks appropriate to the affected layer. Do not regenerate contract artifacts while devnet tests are running. Add adversarial tests for new constraints and inspect public transcripts for newly introduced disclosure. Keep UI status labels honest about simulation, proof generation and actual settlement.

The detailed source of truth is [DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md), with the [PRD](docs/PRD.md), [implementation plan](docs/IMPLEMENTATION_PLAN.md), and [RFQ design](docs/RFQ_DESIGN.md) alongside it.
