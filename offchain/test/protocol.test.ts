import { describe, expect, it } from 'vitest';
import {
  BASE_FEE_LOVELACE,
  CYCLE_MS,
  MIN_REMAINING_TTL_MS,
  MIN_VAULT_LOVELACE,
  SAFETY_MS,
  TIP_REPLICA_BUFFER_MS,
  WIDTH_MS,
} from '../src/config.js';
import {
  calculateFee,
  cip20Metadata,
  cip68AssetNames,
  classifyVaultStatus,
  computeBatchWindow,
  computeChargeWindow,
  computeSubscribeWindow,
  discountPercent,
  isChargeReady,
  posixMsToSlot,
  slotToPosixMs,
  tierName,
} from '../src/protocol.js';
import { cip68VaultDatumData, loadBlueprint, compileScripts } from '../src/plutus.js';
import { loadWalletByAccount } from '../src/wallet.js';

const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('Tier & Fee Calculation', () => {
  it('computes Bronze (1-2), Silver (3-5), Gold (>=6) fees accurately', () => {
    expect(tierName(1)).toBe('Bronze');
    expect(tierName(2)).toBe('Bronze');
    expect(tierName(3)).toBe('Silver');
    expect(tierName(5)).toBe('Silver');
    expect(tierName(6)).toBe('Gold');
    expect(tierName(10)).toBe('Gold');

    expect(discountPercent(1)).toBe(0);
    expect(discountPercent(2)).toBe(0);
    expect(discountPercent(3)).toBe(10);
    expect(discountPercent(5)).toBe(10);
    expect(discountPercent(6)).toBe(20);

    expect(calculateFee(1)).toBe(10_000_000n);
    expect(calculateFee(2)).toBe(10_000_000n);
    expect(calculateFee(3)).toBe(9_000_000n);
    expect(calculateFee(5)).toBe(9_000_000n);
    expect(calculateFee(6)).toBe(8_000_000n);
    expect(BASE_FEE_LOVELACE).toBe(10_000_000n);
  });

  it('generates consistent CIP-68 100/222 asset names', () => {
    const names = cip68AssetNames(1);
    expect(names.refNameHex).toBe('000643b031');
    expect(names.userNameHex).toBe('000de14031');
  });
});

describe('Off-chain Timing & Validity Window Rules', () => {
  it('computes Subscribe window with 160s width and next_due = tx_lower + cycle', () => {
    const now = 1_700_000_000_555;
    const w = computeSubscribeWindow(now);
    expect(w.txUpper - w.txLower).toBe(WIDTH_MS);
    expect(WIDTH_MS).toBe(160_000);
    expect(w.nextDue - w.txLower).toBe(CYCLE_MS);
    expect(w.txLower % 1000).toBe(0);
    expect(w.ready).toBe(true);
  });

  it('enforces SAFETY_MS=20s before Charge and slides next_due from tx_upper', () => {
    const due = 1_700_000_600_000;
    expect(isChargeReady(due, due + 19_000)).toBe(false);
    expect(isChargeReady(due, due + SAFETY_MS)).toBe(true);

    const w = computeChargeWindow(due, due + SAFETY_MS);
    expect(w.ready).toBe(true);
    expect(w.txLower).toBe(due);
    expect(w.txUpper - w.txLower).toBe(160_000);
    expect(w.nextDue).toBe(w.txUpper + CYCLE_MS);
  });

  it('enforces tipSlot replica buffer (5_000 ms) and remaining TTL (>= 60_000 ms)', () => {
    const due = 1_700_000_600_000;
    const nowOk = due + 25_000;
    const dueSlot = posixMsToSlot(due);
    expect(slotToPosixMs(dueSlot)).toBe(due);

    // tipSlot only 4s past due (< 5s buffer) -> NOT ready
    const wLag = computeChargeWindow(due, nowOk, CYCLE_MS, dueSlot + 4);
    expect(wLag.ready).toBe(false);

    // tipSlot exactly 5s past due (>= 5s buffer) -> READY and txLower <= tipMs - 5s
    const wBoundary = computeChargeWindow(due, nowOk, CYCLE_MS, dueSlot + 5);
    expect(wBoundary.ready).toBe(true);
    expect(wBoundary.txLower).toBeLessThanOrEqual(wBoundary.tipMs - TIP_REPLICA_BUFFER_MS);

    // Remaining TTL < 60s (tipSlot = dueSlot+10 => txLower=due+5s => txUpper=due+165s; at now=due+106s, TTL=59s < 60s)
    const nowLateTtl = due + 106_000;
    const wLowTtl = computeChargeWindow(due, nowLateTtl, CYCLE_MS, dueSlot + 10);
    expect(wLowTtl.remainingTtlMs).toBeLessThan(MIN_REMAINING_TTL_MS);
    expect(wLowTtl.ready).toBe(false);
  });

  it('computes Batch window using max(next_due_i)', () => {
    const d1 = 1_700_000_500_000;
    const d2 = 1_700_000_600_000;
    const w = computeBatchWindow([d1, d2], d2 + SAFETY_MS);
    expect(w.maxDue).toBe(d2);
    expect(w.ready).toBe(true);
    expect(w.txLower).toBe(d2);
    expect(w.txUpper - w.txLower).toBe(160_000);
  });
});

describe('Vault Status Classification (Dashboard 3 States)', () => {
  it('classifies ACTIVE, DUE_SUFFICIENT, and DUE_INSUFFICIENT including min-UTxO', () => {
    const due = 1_700_000_600_000;
    expect(
      classifyVaultStatus(
        { lovelace: 20_000_000n, paidPeriods: 1, nextDueMs: due },
        due - 1000,
      ),
    ).toBe('ACTIVE');

    // Next period is 2 (Bronze = 10 ADA), min-UTxO = 2 ADA => need >= 12 ADA
    expect(
      classifyVaultStatus(
        { lovelace: 12_000_000n, paidPeriods: 1, nextDueMs: due },
        due + 1000,
      ),
    ).toBe('DUE_SUFFICIENT');

    // 11.5 ADA is < 10 + 2 => DUE_INSUFFICIENT
    expect(
      classifyVaultStatus(
        { lovelace: 11_500_000n, paidPeriods: 1, nextDueMs: due },
        due + 1000,
      ),
    ).toBe('DUE_INSUFFICIENT');

    // 5 ADA after batch => DUE_INSUFFICIENT
    expect(
      classifyVaultStatus(
        { lovelace: 5_000_000n, paidPeriods: 2, nextDueMs: due },
        due + 1000,
      ),
    ).toBe('DUE_INSUFFICIENT');
    expect(MIN_VAULT_LOVELACE).toBe(2_000_000n);
  });
});

describe('Plutus Blueprint & HD Wallet Derivation', () => {
  it('compiles oracle_nft and subscription_vault scripts from plutus.json', async () => {
    const w0 = await loadWalletByAccount(TEST_MNEMONIC, 0);
    const w1 = await loadWalletByAccount(TEST_MNEMONIC, 1);
    const w2 = await loadWalletByAccount(TEST_MNEMONIC, 2);

    expect(w0.stakeKeyHash).not.toBe(w1.stakeKeyHash);
    expect(w1.stakeKeyHash).not.toBe(w2.stakeKeyHash);

    const bp = loadBlueprint();
    const compiled = compileScripts({
      blueprint: bp,
      oracleSeedTxHash: '0'.repeat(64),
      oracleSeedOutputIndex: 0,
      providerAddress: w0.address,
    });
    expect(compiled.oraclePolicyId).toHaveLength(56);
    expect(compiled.vaultScriptHash).toHaveLength(56);
    expect(compiled.vaultRewardAddress.startsWith('stake_test1')).toBe(true);
    expect(cip20Metadata('test')).toEqual({ msg: ['test'] });
    expect(cip68VaultDatumData(1, 1, 1000)).toBeTruthy();
  });
});
