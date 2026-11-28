// Wicked — the midpoint price attestor.
//
// Midnight has no oracle. There is no on-chain price feed to read, and none is
// on the roadmap. So the price enters Wicked as data signed by a registered
// key and verified inside the proof with `jubjubSchnorrVerify`.
//
// That is better than reading a feed, not a workaround for the lack of one. A
// compromised relay, indexer or RPC endpoint cannot inject a price, because
// the signature is checked as part of the settlement proof. The only trusted
// party is the holder of the attestor key — which is on the ledger, rotatable,
// and the same key for everyone.
//
// Chainlink, Pyth or a direct NBBO feed is the INPUT to this service. None of
// them is an on-chain dependency.

import {
  generateKeyPair,
  keyPairFromScalar,
  bytesEqual,
  sign,
  type KeyPair,
  type Signature,
} from '@wicked/sdk';
import { pureCircuits, type Attest_PriceAttestation } from '../../../contracts/index.js';
import { createHmac } from 'node:crypto';

/** A quote from whatever upstream feed the operator trusts. */
export type Quote = {
  assetId: Uint8Array;
  bid: bigint;
  ask: bigint;
  /** False while the underlying exchange is shut. */
  marketOpen: boolean;
};

/** Where quotes come from. Swap the implementation; the protocol does not change. */
export interface PriceFeed {
  latest(assetId: Uint8Array): Promise<Quote>;
}

export type AttestorConfig = {
  /** How long an attestation stays usable. Short, so a stale price cannot be replayed. */
  validitySeconds: number;
  /**
   * The volatility band, in basis points, published when the market is closed.
   *
   * It is advisory to the matcher. The contract does not honour a closed-market
   * midpoint at all — it requires the two counterparties' limit prices to
   * overlap instead, so they have to agree with each other rather than with a
   * dead Friday quote.
   */
  closedBandBps: number;
};

export const DEFAULT_ATTESTOR_CONFIG: AttestorConfig = {
  validitySeconds: 120,
  closedBandBps: 50,
};

export type SignedAttestation = {
  bindingSalt: Uint8Array;
  attestation: Attest_PriceAttestation;
  signature: Signature;
};

export class PriceAttestor {
  readonly key: KeyPair;

  constructor(
    private readonly feed: PriceFeed,
    private readonly config: AttestorConfig = DEFAULT_ATTESTOR_CONFIG,
    signingScalar?: bigint,
  ) {
    if (!Number.isSafeInteger(config.validitySeconds) || config.validitySeconds <= 0 || config.validitySeconds > 3600 ||
        !Number.isSafeInteger(config.closedBandBps) || config.closedBandBps < 0 || config.closedBandBps > 10_000) {
      throw new Error('wicked: invalid attestor freshness or band configuration');
    }
    this.key = signingScalar === undefined ? generateKeyPair() : keyPairFromScalar(signingScalar);
  }

  get verifyingKey(): { x: bigint; y: bigint } {
    return { x: this.key.x, y: this.key.y };
  }

  /**
   * Fixes and signs the midpoint for one asset in one epoch.
   *
   * Binding `epochNo` is what makes the batch auction honest: an attestation
   * is good for exactly one epoch, so a matcher cannot reach back for a more
   * convenient price from an earlier round.
   */
  async attest(
    assetId: Uint8Array,
    epochNo: bigint,
    now: bigint = BigInt(Math.floor(Date.now() / 1000)),
  ): Promise<SignedAttestation> {
    if (assetId.length !== 32 || epochNo < 0n || epochNo >= 1n << 64n || now < 0n ||
        now + BigInt(this.config.validitySeconds) >= 1n << 64n) {
      throw new Error('wicked: invalid attestation asset, epoch or timestamp');
    }
    const quote = await this.feed.latest(assetId);
    if (!bytesEqual(quote.assetId, assetId)) throw new Error('wicked: feed returned a different asset');
    if (quote.bid >= 1n << 64n || quote.ask >= 1n << 64n) throw new Error('wicked: quote exceeds Uint<64>');
    if (quote.bid <= 0n || quote.ask <= 0n) {
      throw new Error('wicked: refusing to attest a non-positive quote');
    }
    if (quote.ask < quote.bid) {
      throw new Error('wicked: refusing to attest a crossed quote');
    }

    const attestation: Attest_PriceAttestation = {
      assetId: new Uint8Array(assetId),
      // Integer division truncates by half a minor unit at worst, which is
      // below the smallest representable price increment and therefore
      // economically irrelevant — and it is identical for both counterparties.
      midpoint: (quote.bid + quote.ask) / 2n,
      epochNo,
      marketClosed: !quote.marketOpen,
      bandBps: BigInt(this.config.closedBandBps),
      expiry: now + BigInt(this.config.validitySeconds),
    };

    // Signed over the contract's own pure circuit, so the attestor signs
    // exactly the field elements the circuit will verify.
    return {
      // Stable across freshness renewals and restarts with the same signing key.
      // Never publish this salt: it protects the low-entropy midpoint commitment.
      bindingSalt: new Uint8Array(createHmac('sha256', this.key.sk.toString(16).padStart(64, '0'))
        .update('wicked:epoch-salt:v1:')
        .update(assetId)
        .update(`:${epochNo}`)
        .digest()),
      attestation,
      signature: sign(pureCircuits.Attest_priceDigest(attestation), this.key.sk),
    };
  }
}

/** A deterministic feed for tests and local development. */
export class StaticPriceFeed implements PriceFeed {
  private readonly quotes = new Map<string, Quote>();

  set(quote: Quote): void {
    this.quotes.set(Buffer.from(quote.assetId).toString('hex'), quote);
  }

  async latest(assetId: Uint8Array): Promise<Quote> {
    const q = this.quotes.get(Buffer.from(assetId).toString('hex'));
    if (!q) throw new Error('wicked: no quote for that asset');
    return q;
  }
}
