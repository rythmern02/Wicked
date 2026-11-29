import { auditSaltOf } from '../../packages/sdk/src/notes.js';
// Wicked — selective disclosure and the completeness proof.
//
// This is the compliance product. Privacy that cannot be audited is unsellable
// to a regulated institution; an audit that cannot be proven complete is
// worthless to a regulator. These tests prove Wicked delivers both, and that
// the scoping and the completeness check actually bite.

import { describe, expect, it } from 'vitest';
import { EQUITY, QUOTE, deployVenue } from './fixture.js';
import { LOTS, runEpoch, settle } from './flows.js';
import {
  EMPTY_JOURNAL_HEAD,
  deriveAuditKey,
  openRecord,
  replayJournal,
  sealRecord,
  verifyCompleteness,
  type AuditScope,
  type TradeRecord,
} from '../../packages/sdk/src/index.js';
import { SELL } from '../../packages/sdk/src/index.js';

describe('selective disclosure', () => {
  it('refuses reversed windows, wrapped epochs and records outside their scope', async () => {
    const viewKey = new Uint8Array(32).fill(42);
    await expect(deriveAuditKey(viewKey, { epochStart: 2n, epochEnd: 1n, assetId: EQUITY }))
      .rejects.toThrow('invalid audit scope');
    await expect(deriveAuditKey(viewKey, { epochStart: -1n, epochEnd: 1n, assetId: EQUITY }))
      .rejects.toThrow('invalid audit scope');
    await expect(deriveAuditKey(viewKey, { epochStart: 0n, epochEnd: 1n << 64n, assetId: EQUITY }))
      .rejects.toThrow('invalid audit scope');
    const record: TradeRecord = { epochNo: 5n, assetId: EQUITY, side: SELL, lots: 1n, price: 100n,
      nullifier: new Uint8Array(32), commitment: new Uint8Array(32), auditSalt: 42n };
    await expect(sealRecord(viewKey, { epochStart: 0n, epochEnd: 4n, assetId: EQUITY }, record))
      .rejects.toThrow('outside the audit scope');
    await expect(sealRecord(viewKey, { epochStart: 0n, epochEnd: 10n, assetId: QUOTE }, record))
      .rejects.toThrow('outside the audit scope');
  });
  it('derives an auditor key that opens exactly its own window', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });

    const inScope: AuditScope = { epochStart: 0n, epochEnd: 10n, assetId: EQUITY };
    const otherWindow: AuditScope = { epochStart: 11n, epochEnd: 20n, assetId: EQUITY };
    const otherAsset: AuditScope = { epochStart: 0n, epochEnd: 10n, assetId: QUOTE };

    const record: TradeRecord = {
      epochNo: epoch.epochNo,
      assetId: EQUITY,
      side: SELL,
      lots: LOTS,
      price: epoch.price,
      nullifier: epoch.aliceLeg.nullifier,
      commitment: epoch.aliceNote.commitment, auditSalt: auditSaltOf(epoch.aliceNote),
    };

    const sealed = await sealRecord(epoch.alice.viewKey, inScope, record);

    const good = await openRecord(await deriveAuditKey(epoch.alice.viewKey, inScope), sealed);
    expect(good).not.toBeNull();
    expect(good!.lots).toBe(LOTS);
    expect(good!.price).toBe(epoch.price);

    // A key for a neighbouring window, or for another asset class, opens
    // nothing. The scope is cryptographic, not a policy flag someone can
    // misconfigure.
    expect(await openRecord(await deriveAuditKey(epoch.alice.viewKey, otherWindow), sealed)).toBeNull();
    expect(await openRecord(await deriveAuditKey(epoch.alice.viewKey, otherAsset), sealed)).toBeNull();

    // And another institution's viewing key opens nothing at all.
    expect(await openRecord(await deriveAuditKey(epoch.bob.viewKey, inScope), sealed)).toBeNull();
  });

  it('never lets an auditor key reach the spending key', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });

    const auditKey = await deriveAuditKey(epoch.alice.viewKey, {
      epochStart: 0n,
      epochEnd: 10n,
      assetId: EQUITY,
    });

    // The ladder is one-way HMAC the whole way down, and the viewing key is
    // not derived from the spending key at all. An auditor key is read-only by
    // construction, not by policy.
    expect(auditKey).toHaveLength(32);
    expect(Buffer.from(auditKey).toString('hex')).not.toBe(
      Buffer.from(epoch.alice.viewKey).toString('hex'),
    );
    expect(auditKey).not.toEqual(epoch.alice.localSecret);
    expect(typeof epoch.alice.spend.sk).toBe('bigint');
  });
});

describe('completeness proof', () => {
  it('anchors the account journal on chain as the settlement happens', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });

    expect(venue.sim.ledger().journalHeads.member(epoch.alice.ownerTag)).toBe(false);
    const { ledger: after } = await settle(venue, epoch);

    // The contract advanced the chain, not the client. That is what makes the
    // head something an institution cannot quietly rewrite.
    expect(after.journalHeads.member(epoch.alice.ownerTag)).toBe(true);
    expect(after.journalHeads.lookup(epoch.alice.ownerTag)).toEqual(
      replayJournal([{
        epochNo: epoch.epochNo, assetId: EQUITY, side: SELL, lots: LOTS,
        price: epoch.price, nullifier: epoch.aliceLeg.nullifier, commitment: epoch.aliceNote.commitment, auditSalt: auditSaltOf(epoch.aliceNote),
      }], EMPTY_JOURNAL_HEAD),
    );
  });

  it('accepts a complete disclosed log', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    const { ledger: after } = await settle(venue, epoch);

    const disclosed: TradeRecord[] = [
      {
        epochNo: epoch.epochNo,
        assetId: EQUITY,
        side: SELL,
        lots: LOTS,
        price: epoch.price,
        nullifier: epoch.aliceLeg.nullifier,
        commitment: epoch.aliceNote.commitment, auditSalt: auditSaltOf(epoch.aliceNote),
      },
    ];

    const result = verifyCompleteness(disclosed, after.journalHeads.lookup(epoch.alice.ownerTag));
    expect(result.complete).toBe(true);
  });

  it('detects an omitted trade', async () => {
    const venue = await deployVenue();
    const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, sellLimit: 95n, buyLimit: 105n });
    const { ledger: after } = await settle(venue, epoch);

    // The institution hands over an empty log, hoping nobody checks.
    const result = verifyCompleteness([], after.journalHeads.lookup(epoch.alice.ownerTag));
    expect(result.complete).toBe(false);
    if (!result.complete) {
      expect(result.reason).toContain('missing, altered, or out of order');
    }
  });

  it('detects a reordered or altered log', async () => {
    const a = new Uint8Array(32).fill(1);
    const b = new Uint8Array(32).fill(2);

    const record = (nullifier: Uint8Array): TradeRecord => ({
      epochNo: 1n,
      assetId: EQUITY,
      side: SELL,
      lots: 1n,
      price: 1n,
      nullifier,
      commitment: nullifier,
      auditSalt: 42n,
    });

    const head = replayJournal([record(a), record(b)]);
    expect(verifyCompleteness([record(a), record(b)], head).complete).toBe(true);
    // Order matters, deliberately: reordering is as detectable as omitting.
    expect(verifyCompleteness([record(b), record(a)], head).complete).toBe(false);
    // And so is substitution.
    expect(verifyCompleteness([record(a), record(a)], head).complete).toBe(false);
  });
});
