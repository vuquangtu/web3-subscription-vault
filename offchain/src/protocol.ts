import {
  BACK_MS,
  BASE_FEE_LOVELACE,
  CIP68_REF_PREFIX,
  CIP68_USER_PREFIX,
  CYCLE_MS,
  MIN_REMAINING_TTL_MS,
  MIN_VAULT_LOVELACE,
  PREPROD_SLOT_LENGTH_MS,
  PREPROD_ZERO_SLOT,
  PREPROD_ZERO_TIME_MS,
  SAFETY_MS,
  TIP_REPLICA_BUFFER_MS,
  WIDTH_MS,
  toHexUtf8,
} from './config.js';

export type TierName = 'Bronze' | 'Silver' | 'Gold';
export type VaultStatus = 'ACTIVE' | 'DUE_SUFFICIENT' | 'DUE_INSUFFICIENT';

export interface VaultRecord {
  txHash: string;
  outputIndex: number;
  address: string;
  lovelace: bigint;
  memberId: number;
  paidPeriods: number;
  nextDueMs: number;
  tier: TierName;
}

export function discountPercent(paidPeriods: number): number {
  if (paidPeriods >= 6) return 20;
  if (paidPeriods >= 3) return 10;
  return 0;
}

export function tierName(paidPeriods: number): TierName {
  if (paidPeriods >= 6) return 'Gold';
  if (paidPeriods >= 3) return 'Silver';
  return 'Bronze';
}

export function calculateFee(
  paidPeriods: number,
  baseFee: bigint = BASE_FEE_LOVELACE,
): bigint {
  const discount = BigInt(discountPercent(paidPeriods));
  return (baseFee * (100n - discount)) / 100n;
}

export function cip68AssetNames(memberId: number): {
  refNameHex: string;
  userNameHex: string;
} {
  const suffixHex = toHexUtf8(String(memberId));
  return {
    refNameHex: CIP68_REF_PREFIX + suffixHex,
    userNameHex: CIP68_USER_PREFIX + suffixHex,
  };
}

export function floorToSecondMs(ms: number): number {
  return Math.floor(ms / 1000) * 1000;
}

export function ceilToSecondMs(ms: number): number {
  return Math.ceil(ms / 1000) * 1000;
}

export function slotToPosixMs(slot: number): number {
  return PREPROD_ZERO_TIME_MS + (slot - PREPROD_ZERO_SLOT) * PREPROD_SLOT_LENGTH_MS;
}

export function posixMsToSlot(ms: number): number {
  return PREPROD_ZERO_SLOT + Math.floor((ms - PREPROD_ZERO_TIME_MS) / PREPROD_SLOT_LENGTH_MS);
}

function resolveTipMs(nowMs: number, tipSlot?: number): number {
  return tipSlot !== undefined ? slotToPosixMs(tipSlot) : floorToSecondMs(nowMs);
}

export function computeSubscribeWindow(
  nowMs: number,
  cycleMs: number = CYCLE_MS,
  tipSlot?: number,
) {
  const tipMs = resolveTipMs(nowMs, tipSlot);
  const safeTipMs = tipMs - TIP_REPLICA_BUFFER_MS;
  const txLower = Math.min(floorToSecondMs(nowMs - BACK_MS), safeTipMs);
  const txUpper = txLower + WIDTH_MS;
  const nextDue = txLower + cycleMs;
  const remainingTtlMs = txUpper - nowMs;
  const ready = remainingTtlMs >= MIN_REMAINING_TTL_MS;
  return { txLower, txUpper, nextDue, tipMs, safeTipMs, remainingTtlMs, ready };
}

export function isChargeReady(
  nextDueMs: number,
  nowMs: number,
  tipSlot?: number,
): boolean {
  return computeChargeWindow(nextDueMs, nowMs, CYCLE_MS, tipSlot).ready;
}

export function computeChargeWindow(
  nextDueMs: number,
  nowMs: number,
  cycleMs: number = CYCLE_MS,
  tipSlot?: number,
) {
  const minLowerMs = ceilToSecondMs(nextDueMs);
  const tipMs = resolveTipMs(nowMs, tipSlot);
  const safeTipMs = tipMs - TIP_REPLICA_BUFFER_MS;
  const anchorMs = Math.min(floorToSecondMs(nowMs - BACK_MS), safeTipMs);
  const txLower = Math.max(minLowerMs, anchorMs);
  const txUpper = txLower + WIDTH_MS;
  const nextDue = txUpper + cycleMs;
  const remainingTtlMs = txUpper - nowMs;
  const ready =
    nowMs >= minLowerMs + SAFETY_MS &&
    tipMs >= minLowerMs + TIP_REPLICA_BUFFER_MS &&
    remainingTtlMs >= MIN_REMAINING_TTL_MS;
  return {
    ready,
    minLowerMs,
    txLower,
    txUpper,
    nextDue,
    tipMs,
    safeTipMs,
    remainingTtlMs,
  };
}

export function computeBatchWindow(
  dueListMs: number[],
  nowMs: number,
  cycleMs: number = CYCLE_MS,
  tipSlot?: number,
) {
  if (dueListMs.length === 0) {
    throw new Error('Batch due list cannot be empty');
  }
  const maxDue = Math.max(...dueListMs);
  const w = computeChargeWindow(maxDue, nowMs, cycleMs, tipSlot);
  return { maxDue, ...w };
}

export function classifyVaultStatus(
  vault: Pick<VaultRecord, 'lovelace' | 'paidPeriods' | 'nextDueMs'>,
  nowMs: number,
  minVaultLovelace: bigint = MIN_VAULT_LOVELACE,
  baseFee: bigint = BASE_FEE_LOVELACE,
): VaultStatus {
  if (nowMs < vault.nextDueMs) {
    return 'ACTIVE';
  }
  const nextFee = calculateFee(vault.paidPeriods + 1, baseFee);
  if (vault.lovelace >= nextFee + minVaultLovelace) {
    return 'DUE_SUFFICIENT';
  }
  return 'DUE_INSUFFICIENT';
}

export function cip20Metadata(label: string) {
  return { msg: [label] };
}
