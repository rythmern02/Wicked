// Wicked — Tier 3 omnibus bundling and the settlement adapter.
//
// Tier 3 is not wired to anything live, and cannot be: Midnight's EVM NightMode
// and its bridges to other chains are Q4 2026 / Q1 2027 roadmap items with no
// shipped marker. Robinhood Chain itself is real and live; the path to it is
// not.
//
// So the logic is written and tested now, against a deterministic mock, and
// nothing in Tiers 1 or 2 imports it. When NightMode ships, Tier 3 becomes one
// implementation of `SettlementAdapter` rather than a redesign.

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BUNDLER,
  MockAdapter,
  OmnibusBundler,
  type NetFlow,
} from '../../packages/adapter/src/index.js';
import { bytes32FromString } from '../../packages/sdk/src/index.js';

const EQUITY = bytes32FromString('tNVDA');

let participant = 0;
const flow = (netLots: bigint): NetFlow => ({ assetId: EQUITY, netLots, participantId: `account-${participant++}` });

describe('omnibus bundling', () => {
  it('counts distinct accounts with nonzero residuals, not flow entries', () => {
    const bundler = new OmnibusBundler();
    const one = { ...flow(10n), participantId: 'same-account' };
    expect(bundler.bundle([one, one, one])).toBeNull();
    expect(bundler.bundle([flow(1n), { ...one, netLots: 10n }, { ...one, netLots: -10n }, flow(2n)])).toBeNull();
  });

  it('rejects mixed assets and invalid privacy configuration', () => {
    expect(() => new OmnibusBundler({ minParticipants: 1, bucketMs: 1, jitterMs: 0 })).toThrow('configuration');
    expect(() => new OmnibusBundler({ minParticipants: 3, bucketMs: 0, jitterMs: 0 })).toThrow('configuration');
    expect(() => new OmnibusBundler().bundle([flow(1n), flow(2n), {
      ...flow(3n), assetId: bytes32FromString('another-asset'),
    }])).toThrow('different assets');
  });

  it('does not send internal participant IDs outside the bundler', () => {
    const result = new OmnibusBundler().bundle([flow(1n), flow(2n), flow(3n)])!;
    expect(JSON.stringify({ ...result, netLots: result.netLots.toString() })).not.toContain('account-');
  });

  it('routes idempotently and rejects forged receipts and conflicting bundle reuse', async () => {
    const adapter = new MockAdapter(100n);
    const bundle = new OmnibusBundler().bundle([flow(1n), flow(2n), flow(3n)], 0)!;
    const receipt = await adapter.route(bundle);
    expect(await adapter.route(bundle)).toEqual(receipt);
    expect(await adapter.confirm({ ...receipt, filledLots: 999n })).toBe(false);
    expect(await adapter.confirm({ ...receipt, bundleId: 'never-submitted' })).toBe(false);
    await expect(adapter.route({ ...bundle, netLots: 999n })).rejects.toThrow('different contents');
    await expect(adapter.route({ ...bundle, releaseAt: Date.now() + 60_000 })).rejects.toThrow('not released');
  });
  it('refuses to bundle too few participants rather than degrading quietly', () => {
    const bundler = new OmnibusBundler();
    // A "bundle" of one is that user's order routed in public. Silently
    // degrading to it would be worse than not routing at all, because the user
    // believes they are hidden.
    expect(bundler.bundle([flow(10n)])).toBeNull();
    expect(bundler.bundle([flow(10n), flow(5n)])).toBeNull();
    expect(bundler.bundle([flow(10n), flow(5n), flow(3n)])).not.toBeNull();
  });

  it('nets opposing flow before routing anything externally', () => {
    const bundler = new OmnibusBundler();
    // Flow that cancels never reaches an external venue, which is the cheapest
    // possible execution: zero fee, zero impact, zero disclosure.
    expect(bundler.bundle([flow(10n), flow(-4n), flow(-6n)])).toBeNull();

    const partial = bundler.bundle([flow(10n), flow(-4n), flow(-2n)]);
    expect(partial).not.toBeNull();
    expect(partial!.netLots).toBe(4n);
    expect(partial!.participants).toBe(3);
  });

  it('time-buckets and jitters the release so bundles are not a heartbeat', () => {
    const bundler = new OmnibusBundler(DEFAULT_BUNDLER);
    const now = 1_000_000;
    const releases = new Set<number>();
    for (let i = 0; i < 25; i++) {
      const bundle = bundler.bundle([flow(10n), flow(2n), flow(1n)], now);
      releases.add(bundle!.releaseAt);
    }
    const bucket = Math.ceil(now / DEFAULT_BUNDLER.bucketMs) * DEFAULT_BUNDLER.bucketMs;
    for (const r of releases) {
      expect(r).toBeGreaterThanOrEqual(bucket);
      expect(r).toBeLessThan(bucket + DEFAULT_BUNDLER.jitterMs);
    }
    // A fixed cadence would be a fingerprint in itself.
    expect(releases.size).toBeGreaterThan(1);
  });

  it('gives the external venue one net swap and no individual order', async () => {
    const bundler = new OmnibusBundler();
    const adapter = new MockAdapter(100n, 25n);

    const bundle = bundler.bundle([flow(30n), flow(-10n), flow(-5n), flow(20n)], 0)!;
    expect(bundle.netLots).toBe(35n);

    const receipt = await adapter.route(bundle);
    // Four users' residual interest leaves as exactly one fill.
    expect(receipt.filledLots).toBe(35n);
    expect(await adapter.confirm(receipt)).toBe(true);

    // Buying pays up; the sign of the net flow decides which way slippage runs.
    expect(receipt.averagePricePerLot).toBe(100n + (100n * 25n) / 10_000n);
  });

  it('quotes through the adapter interface without touching the core contracts', async () => {
    const adapter = new MockAdapter(100n);
    const quote = await adapter.quote(EQUITY, 50n);
    expect(adapter.name).toBe('mock');
    expect(quote.lots).toBe(50n);
    expect(quote.pricePerLot).toBe(100n);
  });
});
