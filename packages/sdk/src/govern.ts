// Wicked SDK — the admin surface.
//
// Governance goes through one circuit, `govern`, rather than nine.
//
// WHY. Every exported circuit puts a verifier key into the deploy transaction,
// and ledger 9 refuses a transaction past a hard size limit: a Wicked deploy
// carrying sixteen verifier keys is rejected outright with "Transaction would
// exhaust the block limits", with no workaround short of a runtime upgrade.
// Nine verifier keys spent on rarely-used admin operations is budget taken
// from the circuits that carry the protocol.
//
// The cost is a dispatch with a few unused parameters per action. These
// builders hide that, so call sites stay readable and nobody has to remember
// which slot an action uses.

import {
  jubjubPointX,
  jubjubPointY,
  jubjubSchnorrVerifyingKey,
} from '@midnight-ntwrk/compact-runtime';
import { GovAction } from '../../../contracts/index.js';

export { GovAction };

// A VALID Jubjub point to pass when an action does not rotate a key.
//
// This is not padding, and 0,0 will not do. A Compact circuit evaluates EVERY
// branch — the conditional picks which ledger writes land, not which
// arithmetic runs — so `constructJubjubPoint(x, y)` in the key-rotation
// branches executes on every `govern` call, whatever action was asked for.
// Hand it a point that is not on the curve and the proof server refuses the
// whole transaction with `BadInput("Cannot build a Jubjub point from (-, -)")`,
// naming no circuit and no field.
//
// Worth knowing: the JavaScript runtime happily accepts (0, 0), so this fails
// only at proving time, on a real proof server, in a message that points
// nowhere near the cause. The curve generator is a valid point, is constructed
// and discarded on every non-rotation call, and is never written to the ledger
// unless a rotation branch is actually taken.
const GENERATOR = jubjubSchnorrVerifyingKey(1n);
const GEN_X = jubjubPointX(GENERATOR);
const GEN_Y = jubjubPointY(GENERATOR);

/** The argument tuple `govern` takes, in order. */
export type GovernArgs = [GovAction, Uint8Array, Uint8Array, bigint, bigint, bigint, boolean];

const ZERO32 = new Uint8Array(32);

const args = (
  action: GovAction,
  over: Partial<{ b32a: Uint8Array; b32b: Uint8Array; num: bigint; x: bigint; y: bigint; flag: boolean }> = {},
): GovernArgs => [
  action,
  over.b32a ?? ZERO32,
  over.b32b ?? ZERO32,
  over.num ?? 0n,
  over.x ?? GEN_X,
  over.y ?? GEN_Y,
  over.flag ?? false,
];

export const govern = {
  registerAsset: (assetId: Uint8Array, color: Uint8Array, lotSize: bigint): GovernArgs =>
    args(GovAction.RegisterAsset, { b32a: assetId, b32b: color, num: lotSize }),

  admitAccount: (accountTag: Uint8Array): GovernArgs =>
    args(GovAction.AdmitAccount, { b32a: accountTag }),

  /** Revokes by leaf index, and burns every historic root so it bites at once. */
  revokeAccount: (index: bigint): GovernArgs => args(GovAction.RevokeAccount, { num: index }),

  setAssetActive: (assetId: Uint8Array, active: boolean): GovernArgs =>
    args(GovAction.SetAssetActive, { b32a: assetId, flag: active }),

  setMinPolicyVersion: (version: bigint): GovernArgs =>
    args(GovAction.SetMinPolicyVersion, { num: version }),

  rotateOracleKey: (x: bigint, y: bigint): GovernArgs =>
    args(GovAction.RotateOracleKey, { x, y }),

  rotateIssuerKey: (x: bigint, y: bigint): GovernArgs =>
    args(GovAction.RotateIssuerKey, { x, y }),

  /** Takes the incoming admin's derived tag, never a secret. */
  rotateAdmin: (newAdminTag: Uint8Array): GovernArgs =>
    args(GovAction.RotateAdmin, { b32a: newAdminTag }),

  setFeeBps: (bps: bigint): GovernArgs => args(GovAction.SetFeeBps, { num: bps }),

  setPaused: (paused: boolean): GovernArgs => args(GovAction.SetPaused, { flag: paused }),
  setTreasuryOwner: (owner: Uint8Array): GovernArgs => args(GovAction.SetTreasuryOwner, { b32a: owner }),
} as const;
