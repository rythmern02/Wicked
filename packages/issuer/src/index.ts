// Wicked — the compliance credential issuer.
//
// This stands in for an accredited KYB/KYC provider running TRM or Chainalysis
// screening. It is the only party that ever sees an institution's identity
// documents, jurisdiction or accreditation evidence. None of that reaches
// Wicked, and none of it reaches the chain.
//
// ---------------------------------------------------------------------------
// WHY THE JURISDICTION CHECK LIVES HERE AND NOT IN THE CIRCUIT
// ---------------------------------------------------------------------------
// The obvious design is to put a jurisdiction code in the credential and have
// the contract check it against a restricted set on the ledger. That is a
// privacy bug. Every `Set.member` and `Map.lookup` on a Midnight ledger
// requires disclosing the key, so checking the jurisdiction on chain would
// publish each trader's jurisdiction. For a venue whose entire proposition is
// that nothing is observable, that is not a trade-off, it is a defeat.
//
// So the issuer — which already knows the restricted set, and which is the
// party legally accountable for the determination — collapses the decision
// into one `venueEligible` bit and signs it. The circuit asserts the bit. The
// jurisdiction stays in the issuer's records, where it belongs.

import {
  generateKeyPair,
  keyPairFromScalar,
  sign,
  type KeyPair,
  type Signature,
} from '@wicked/sdk';
import { pureCircuits, type Attest_Credential } from '../../../contracts/index.js';

/** What the issuer learns off-chain. None of it is ever published. */
export type ScreeningResult = {
  /** ISO-3166 numeric, or any internal coding. Never leaves the issuer. */
  jurisdictionCode: number;
  /** Accreditation tier, 0 (none) upward. The only graded value that is signed. */
  tier: number;
  sanctioned: boolean;
};

export type IssuerPolicy = {
  /** Jurisdictions barred from the venue, e.g. the United States for Stock Tokens. */
  restrictedJurisdictions: ReadonlySet<number>;
  /** Bumped whenever the screening methodology changes. */
  policyVersion: number;
  /** Credential lifetime in seconds. */
  validitySeconds: number;
};

export const DEFAULT_POLICY: IssuerPolicy = {
  // Robinhood Chain Stock Tokens are restricted in the United States, so the
  // reference policy bars it. This is a configuration value, not a law.
  restrictedJurisdictions: new Set([840]),
  policyVersion: 1,
  validitySeconds: 90 * 24 * 60 * 60,
};

export type IssuedCredential = {
  credential: Attest_Credential;
  signature: Signature;
};

export class CredentialIssuer {
  readonly key: KeyPair;
  private readonly policy: IssuerPolicy;

  constructor(policy: IssuerPolicy = DEFAULT_POLICY, signingScalar?: bigint) {
    this.key = signingScalar === undefined ? generateKeyPair() : keyPairFromScalar(signingScalar);
    this.policy = policy;
  }

  /** The verifying key the contract is deployed with, or rotated to. */
  get verifyingKey(): { x: bigint; y: bigint } {
    return { x: this.key.x, y: this.key.y };
  }

  /**
   * Issues a credential bound to one trading key.
   *
   * `accountTag` must be the holder's `ownerTag`. That binding is what stops a
   * credential becoming a generic venue pass that anyone could present
   * alongside somebody else's note — the contract asserts the two are equal
   * before it lets a note move.
   */
  issue(
    accountTag: Uint8Array,
    screening: ScreeningResult,
    now: bigint = BigInt(Math.floor(Date.now() / 1000)),
  ): IssuedCredential {
    const eligible =
      !screening.sanctioned &&
      !this.policy.restrictedJurisdictions.has(screening.jurisdictionCode) &&
      screening.tier > 0;

    const credential: Attest_Credential = {
      accountTag,
      tier: BigInt(screening.tier),
      policyVersion: BigInt(this.policy.policyVersion),
      venueEligible: eligible,
      expiry: now + BigInt(this.policy.validitySeconds),
    };

    // The digest comes from the contract's own pure circuit, so the issuer
    // signs exactly what the circuit will verify.
    return {
      credential,
      signature: sign(pureCircuits.Attest_credentialDigest(credential), this.key.sk),
    };
  }

  /**
   * Whether this account should currently be in the on-chain eligibility tree.
   *
   * Screening is continuous, so this is re-evaluated on a schedule: an account
   * that becomes sanctioned on a Tuesday is revoked on Tuesday, rather than
   * whenever its credential happens to expire.
   */
  shouldRemainAdmitted(screening: ScreeningResult): boolean {
    return (
      !screening.sanctioned && !this.policy.restrictedJurisdictions.has(screening.jurisdictionCode)
    );
  }
}
