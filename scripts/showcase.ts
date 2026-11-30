// Local synthetic showcase. Never loads a funded wallet or sends a chain transaction.
import { createServer, type Plugin } from 'vite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  createAccount, createOrder, createNote, buildLeg, settlementAmounts, toHex, bytes32FromString,
  auditSaltOf, deriveAuditKey, sealRecord, openRecord, verifyCompleteness,
  createBlindRfq, BlindRfqBook, signRfqQuote, randomBytes32, publicRfqRequest,
  type TradeRecord,
  noteCommitment, signWithdrawal,
} from '../packages/sdk/src/index.js';
import { deployVenue, EQUITY, QUOTE, FEE_BPS, eligibilityPath, notePath, type Venue } from '../test/sim/fixture.js';
import { runEpoch, settle } from '../test/sim/flows.js';
import { createWickedPrivateState } from '../contracts/witnesses.js';
import config from '../web/vite.config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const session = createAccount();
let lastAudit: { record: TradeRecord; head: Uint8Array; viewKey: Uint8Array } | undefined;
let busy = false;
let scenario: { venue: Venue; epoch: Awaited<ReturnType<typeof runEpoch>>; side: bigint; withdrawn: boolean } | undefined;
const json = (value: unknown) => JSON.stringify(value, (_, v: unknown) =>
  typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? toHex(v) : v);
const integer = (value: unknown, label: string, max: bigint) => {
  if (typeof value !== 'string' || !/^[0-9]{1,12}$/.test(value)) throw new Error(`${label} must be a whole number.`);
  const n = BigInt(value);
  if (n < 1n || n > max) throw new Error(`${label} must be between 1 and ${max}.`);
  return n;
};
const input = (body: Record<string, unknown>) => {
  if (body.side !== 'buy' && body.side !== 'sell') throw new Error('Choose buy or sell.');
  return { side: body.side === 'buy' ? 1n : 0n, lots: integer(body.lots, 'Quantity', 1000n),
    limit: integer(body.limit, 'Limit price', 1_000_000n) };
};

const bridge: Plugin = {
  name: 'wicked-local-sdk',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:5173');
      if (!url.pathname.startsWith('/api/')) return next();
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const send = (value: unknown, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(json(value)); };
      try {
        if (req.headers.origin && !['http://127.0.0.1:5173', 'http://localhost:5173'].includes(req.headers.origin)) return send({ error: 'Local origin required.' }, 403);
        if (req.method === 'GET' && url.pathname === '/api/info') return send({
          mode: 'Local SDK simulation', owner: session.ownerTag,
          deployment: JSON.parse(await readFile(path.join(root, 'deployments/local.json'), 'utf8')),
        });
        if (req.method === 'GET' && url.pathname === '/api/readme') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.end(await readFile(path.join(root, 'README.md'), 'utf8'));
        }
        if (req.method !== 'POST') return send({ error: 'Endpoint not found.' }, 404);
        let raw = '';
        for await (const chunk of req) {
          raw += String(chunk);
          if (Buffer.byteLength(raw) > 4096) return send({ error: 'Request too large.' }, 413);
        }
        const parsed: unknown = JSON.parse(raw || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid request.');
        const body = parsed as Record<string, unknown>;
        if (url.pathname === '/api/preview') {
          const { side, lots, limit } = input(body);
          const amounts = settlementAmounts(lots, 100n, FEE_BPS);
          const order = createOrder({ side, assetId: EQUITY, lots, limitPrice: limit,
            expiry: BigInt(Math.floor(Date.now() / 1000)) + 3600n, owner: session.ownerTag });
          const note = createNote(side === 1n ? QUOTE : EQUITY, side === 1n ? 500_000n : 1000n, session.ownerTag);
          const leg = buildLeg(session, { order, inputNote: note, takeAsset: side === 1n ? EQUITY : QUOTE,
            takeAmount: side === 1n ? lots : amounts.sellerTake,
            giveAmount: side === 1n ? amounts.buyerGive : lots, price: 100n, epochNo: 1n });
          return send({ commitment: order.commitment, nullifier: leg.nullifier, proceeds: leg.proceedsNote.commitment,
            signatureCreated: true, ...amounts, price: '100', lots,
            executable: side === 1n ? limit >= 100n : limit <= 100n });
        }
        if (url.pathname === '/api/settle') {
          if (busy) return send({ error: 'A simulation is already running. Try again shortly.' }, 409);
          const { side, lots, limit } = input(body);
          if ((side === 1n && limit < 100n) || (side === 0n && limit > 100n)) throw new Error('Your limit does not cross the reference midpoint of 100 USDG.');
          busy = true;
          try {
            const venue = await deployVenue();
            const epoch = await runEpoch(venue, { bid: 99n, ask: 101n, lots,
              sellLimit: side === 0n ? limit : 95n, buyLimit: side === 1n ? limit : 105n });
            const before = [...venue.sim.ledger().vault].map(([key, coin]) => [toHex(key), coin.value.toString()]);
            const { ledger } = await settle(venue, epoch);
            const after = [...ledger.vault].map(([key, coin]) => [toHex(key), coin.value.toString()]);
            const who = side === 1n ? epoch.bob : epoch.alice;
            const leg = side === 1n ? epoch.bobLeg : epoch.aliceLeg;
            const note = side === 1n ? epoch.bobNote : epoch.aliceNote;
            lastAudit = { viewKey: who.viewKey, head: ledger.journalHeads.lookup(who.ownerTag), record: {
              epochNo: epoch.epochNo, assetId: EQUITY, side, lots, price: epoch.price,
              nullifier: leg.nullifier, commitment: note.commitment, auditSalt: auditSaltOf(note),
            } };
            scenario = { venue, epoch, side, withdrawn: false };
            return send({ mode: 'Compiled-contract simulation; no proof or transaction submitted',
              lots, price: epoch.price, ...epoch.economics, spentNotes: ledger.spent.size(),
              outputs: [epoch.aliceLeg.proceedsNote.commitment, epoch.aliceLeg.changeNote.commitment,
                epoch.bobLeg.proceedsNote.commitment, epoch.bobLeg.changeNote.commitment,
                noteCommitment(QUOTE, epoch.economics.fee * 2n, ledger.treasuryOwner, venue.sim.privateState.lastTreasuryR!)],
              journalHead: lastAudit.head, vaultUnchanged: JSON.stringify(before) === JSON.stringify(after),
              epoch: epoch.epochNo, side: body.side, timestamp: new Date().toISOString(),
              quoteBalance: side === 1n ? leg.changeNote.amount : leg.proceedsNote.amount,
              equityBalance: side === 1n ? leg.proceedsNote.amount : leg.changeNote.amount });
          } finally { busy = false; }
        }
        if (url.pathname === '/api/withdraw') {
          if (!scenario || scenario.withdrawn) throw new Error('Run a fresh settlement simulation first.');
          const { venue, epoch, side } = scenario;
          const who = side === 1n ? epoch.bob : epoch.alice;
          const credential = side === 1n ? epoch.bobCred : epoch.aliceCred;
          const note = (side === 1n ? epoch.bobLeg : epoch.aliceLeg).proceedsNote;
          const color = venue.sim.ledger().assets.lookup(note.assetId).color;
          const coin = [...venue.sim.ledger().vault].find(([, c]) => toHex(c.color) === toHex(color) && c.value >= note.amount);
          if (!coin) throw new Error('No simulator coin covers this withdrawal.');
          const recipient = { bytes: randomBytes32() };
          venue.sim.privateState = createWickedPrivateState(who.localSecret, {
            caller: { ...credential, eligibilityPath: eligibilityPath(venue, who.ownerTag) },
            withdrawAuth: { signature: signWithdrawal(who, note, recipient.bytes, epoch.epochNo), notePath: notePath(venue, note.commitment) },
          });
          await venue.sim.call('withdraw', note.assetId, note.amount, who.ownerTag, who.spend.x, who.spend.y,
            note.r, coin[0], recipient);
          scenario.withdrawn = true;
          const remaining = [...venue.sim.ledger().vault].filter(([, c]) => toHex(c.color) === toHex(color)).reduce((n,[,c]) => n+c.value,0n);
          return send({ amount: note.amount, asset: side === 1n ? 'tNVDA' : 'USDG', spentNotes: venue.sim.ledger().spent.size(),
            changePreserved: remaining === coin[1].value - note.amount });
        }
        if (url.pathname === '/api/audit') {
          if (!lastAudit) throw new Error('Run a settlement simulation first.');
          const { record, head, viewKey } = lastAudit;
          const scope = { epochStart: 0n, epochEnd: 10n, assetId: EQUITY };
          const sealed = await sealRecord(viewKey, scope, record);
          const opened = await openRecord(await deriveAuditKey(viewKey, scope), sealed);
          return send({ complete: verifyCompleteness([record], head).complete,
            omissionDetected: !verifyCompleteness([], head).complete, decrypted: opened !== null,
            journalHead: head, note: 'Whole-settlement journal check, not a scoped ZK completeness proof.' });
        }
        if (url.pathname === '/api/rfq') {
          const { side, lots, limit } = input(body);
          const now = BigInt(Math.floor(Date.now() / 1000));
          const { request, opening } = createBlindRfq({ venue: bytes32FromString('wicked:local-showcase'),
            assetId: EQUITY, quoteAssetId: QUOTE, expiry: now + 60n, side, lots, limitPrice: limit, owner: session.ownerTag }, now);
          const makers = [createAccount(), createAccount()];
          const policies = makers.map((m) => ({ owner: m.ownerTag, vkX: m.spend.x, vkY: m.spend.y, bondId: randomBytes32() }));
          const book = new BlindRfqBook(request, policies, now);
          makers.forEach((m, i) => book.addQuote(signRfqQuote(m, request, { bidPrice: i === 0 ? 99n : 100n,
            askPrice: i === 0 ? 101n : 100n, expiry: now + 30n, bondId: policies[i]!.bondId }, now), now));
          const best = book.select(opening, now);
          return send({ request: publicRfqRequest(request), quotesVerified: 2,
            selectedPrice: best?.price ?? null, status: 'Discovery only. Bonds and inventory are not escrowed; no fill executed.' });
        }
        return send({ error: 'Endpoint not found.' }, 404);
      } catch (error) {
        send({ error: error instanceof Error ? error.message : 'The local SDK operation failed.' }, 400);
      }
    });
  },
};
const server = await createServer({ ...config, configFile: false, plugins: [bridge] });
await server.listen();
server.printUrls();
console.log('Wicked showcase: real SDK + compiled-contract simulation. No wallet, network transaction, or live price feed.');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void server.close().then(() => process.exit(0)));
