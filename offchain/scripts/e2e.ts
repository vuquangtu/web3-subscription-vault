import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { MeshTxBuilder } from '@meshsdk/core';
import {
  BASE_FEE_LOVELACE,
  CYCLE_MS,
  MAX_WINDOW_MS,
  MIN_REMAINING_TTL_MS,
  PREPROD_EXPLORER_TX,
  SAFETY_MS,
  TIP_REPLICA_BUFFER_MS,
} from '../src/config.js';
import {
  computeBatchWindow,
  computeChargeWindow,
  posixMsToSlot,
} from '../src/protocol.js';
import { createProviderFromEnv } from '../src/provider.js';
import { loadWalletByAccount } from '../src/wallet.js';
import { CompiledScripts, compileScripts, loadBlueprint } from '../src/plutus.js';
import {
  TxBuildResult,
  buildBatchCollectTx,
  buildCancelTx,
  buildChargeTx,
  buildDeployOracleTx,
  buildRegisterStakeTx,
  buildSubscribeTx,
  buildTopUpTx,
  vaultScriptAddress,
} from '../src/builders.js';
import {
  fetchLatestTipSlot,
  findOracleUtxo,
  findVaultUtxoByMemberId,
  waitForTxConfirmation,
} from '../src/chain.js';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

const STATE_PATH = path.resolve(process.cwd(), '../e2e-state.json');

interface VaultMeta {
  label: string;
  accountIndex: 1 | 2;
  memberId: number;
  vaultAddress: string;
  nextDueMs: number;
}

interface E2EState {
  currentStep: string;
  pendingTxHash?: string;
  pendingStep?: string;
  pendingLabel?: string;
  readyAtMs?: number;
  oracleSeedTxHash?: string;
  oracleSeedOutputIndex?: number;
  scripts?: CompiledScripts;
  vaults: Record<'A' | 'B' | 'C' | 'D', VaultMeta | undefined>;
  txs: Record<
    string,
    { step: string; label: string; txHash: string; url: string; timestamp: string }
  >;
}

const STEP_ORDER = [
  'auto_fund',
  'deploy_oracle',
  'register_stake',
  'subscribe_a',
  'subscribe_b',
  'subscribe_c',
  'subscribe_d',
  'topup_c',
  'cancel_c',
  'charge_a_1',
  'charge_a_2',
  'charge_b_late',
  'batch_collect_abd',
  'done',
] as const;

function loadState(): E2EState {
  if (fs.existsSync(STATE_PATH)) {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) as E2EState;
  }
  return {
    currentStep: 'auto_fund',
    vaults: { A: undefined, B: undefined, C: undefined, D: undefined },
    txs: {},
  };
}

function saveState(state: E2EState) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), { mode: 0o600 });
}

function nextStepOf(step: string): string {
  const idx = STEP_ORDER.indexOf(step as (typeof STEP_ORDER)[number]);
  if (idx === -1 || idx + 1 >= STEP_ORDER.length) return 'done';
  return STEP_ORDER[idx + 1];
}

async function getAdaBalance(wallet: Awaited<ReturnType<typeof loadWalletByAccount>>['wallet']): Promise<bigint> {
  const utxos = await wallet.getUtxos();
  return utxos.reduce((acc, u) => {
    const lov = u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0';
    return acc + BigInt(lov);
  }, 0n);
}

function assertDryRunInvariants(
  res: TxBuildResult,
  tipSlot: number,
  maxDueMs: number,
  nowMs: number,
) {
  const s = res.summary;
  if (
    s.validitySlotLower === undefined ||
    s.validitySlotUpper === undefined ||
    s.txLowerMs === undefined ||
    s.txUpperMs === undefined
  ) {
    throw new Error(`Missing validity summary on ${res.action}`);
  }
  if (s.validitySlotLower > tipSlot - 5) {
    throw new Error(
      `Invariant failed: invalidBefore (${s.validitySlotLower}) > tipSlot - 5 (${tipSlot - 5})`,
    );
  }
  if (s.txLowerMs < maxDueMs) {
    throw new Error(
      `Invariant failed: txLowerMs (${s.txLowerMs}) < maxDue (${maxDueMs})`,
    );
  }
  if (s.txUpperMs - s.txLowerMs > MAX_WINDOW_MS) {
    throw new Error(
      `Invariant failed: window (${s.txUpperMs - s.txLowerMs}) > ${MAX_WINDOW_MS}`,
    );
  }
  if (s.txUpperMs - nowMs < MIN_REMAINING_TTL_MS) {
    throw new Error(
      `Invariant failed: remaining TTL (${s.txUpperMs - nowMs}) < ${MIN_REMAINING_TTL_MS}`,
    );
  }
}

async function runDryRun(
  state: E2EState,
  provider: ReturnType<typeof createProviderFromEnv>,
  w0: Awaited<ReturnType<typeof loadWalletByAccount>>,
  w1: Awaited<ReturnType<typeof loadWalletByAccount>>,
  w2: Awaited<ReturnType<typeof loadWalletByAccount>>,
) {
  if (!state.scripts || state.currentStep === 'done' || state.currentStep === 'auto_fund') {
    console.log('--- DRY-RUN PLAN ---');
    console.log('1. Precondition check: Account 0 >= 350 tADA');
    console.log('2. Auto-Fund: Account 1 or 2 < 100 tADA -> send 150 tADA each from Account 0');
    console.log('3. Setup: DeployOracle + RegisterStake');
    console.log('4. Subscribe A (35 ADA), B (25 ADA), C (5 ADA) [Sub #1], D (15 ADA)');
    console.log('5. TopUp C (+10 ADA) [Sub #2] -> Cancel C [Sub #3]');
    console.log('6. Charge A kỳ 2 -> Charge A kỳ 3 Silver [Sub #4]');
    console.log('7. Charge B trễ (>1 cycle) [Sub #5]');
    console.log('8. Batch Collect 3 vaults (A, B, D) [Sub #6] (D left with ~5 ADA)');
    console.log(`Current step: ${state.currentStep}`);
    console.log('Dry-run OK. Pass --send to execute on Preprod.');
    return;
  }

  if (state.pendingTxHash) {
    console.log(`[DRY-RUN] Pending tx exists: ${state.pendingTxHash} (step=${state.pendingStep}). Run --send to confirm.`);
    return;
  }

  const scripts = state.scripts;
  const step = state.currentStep;
  const tipSlot = await fetchLatestTipSlot(provider);
  const nowMs = Date.now();
  console.log(`[DRY-RUN] step=${step} | tipSlot=${tipSlot} | now=${new Date(nowMs).toISOString()}`);

  if (step === 'charge_a_1' || step === 'charge_a_2') {
    const va = state.vaults.A!;
    const found = await findVaultUtxoByMemberId(provider, va.vaultAddress, scripts.vaultScriptHash, va.memberId);
    if (!found) throw new Error('Vault A not found');
    const win = computeChargeWindow(found.vault.nextDueMs, nowMs, CYCLE_MS, tipSlot);
    if (!win.ready) {
      const minReqSlot = posixMsToSlot(win.minLowerMs + TIP_REPLICA_BUFFER_MS);
      const waitClock = Math.max(0, Math.ceil((win.minLowerMs + SAFETY_MS - nowMs) / 1000));
      console.log(
        `[DRY-RUN WAITING] step=${step} | onChainNextDue=${found.vault.nextDueMs} | tipSlot=${tipSlot} | minRequiredSlot=${minReqSlot} | clockWaitSec=${waitClock}`,
      );
      return;
    }
    const res = await buildChargeTx({
      provider,
      providerWallet: w0.wallet,
      scripts,
      vaultUtxo: found.utxo,
      vault: found.vault,
      nowMs,
      tipSlot,
      baseFee: BASE_FEE_LOVELACE,
    });
    assertDryRunInvariants(res, tipSlot, found.vault.nextDueMs, nowMs);
    console.log(`[DRY-RUN OK] ${step} | slotRange=[${res.summary.validitySlotLower}, ${res.summary.validitySlotUpper}] | tipSlot=${tipSlot} | feeToProvider=${res.summary.totalFeeToProviderLovelace}`);
    return;
  }

  if (step === 'charge_b_late') {
    const vb = state.vaults.B!;
    const found = await findVaultUtxoByMemberId(provider, vb.vaultAddress, scripts.vaultScriptHash, vb.memberId);
    if (!found) throw new Error('Vault B not found');
    const lateReadyAt = found.vault.nextDueMs + CYCLE_MS + SAFETY_MS;
    const win = computeChargeWindow(found.vault.nextDueMs, nowMs, CYCLE_MS, tipSlot);
    if (nowMs < lateReadyAt || !win.ready) {
      const minReqSlot = posixMsToSlot(win.minLowerMs + TIP_REPLICA_BUFFER_MS);
      const waitClock = Math.max(0, Math.ceil((lateReadyAt - nowMs) / 1000));
      console.log(
        `[DRY-RUN WAITING] step=${step} | onChainNextDue=${found.vault.nextDueMs} | tipSlot=${tipSlot} | minRequiredSlot=${minReqSlot} | lateWaitSec=${waitClock}`,
      );
      return;
    }
    const res = await buildChargeTx({
      provider,
      providerWallet: w0.wallet,
      scripts,
      vaultUtxo: found.utxo,
      vault: found.vault,
      nowMs,
      tipSlot,
      baseFee: BASE_FEE_LOVELACE,
    });
    assertDryRunInvariants(res, tipSlot, found.vault.nextDueMs, nowMs);
    console.log(`[DRY-RUN OK] ${step} | slotRange=[${res.summary.validitySlotLower}, ${res.summary.validitySlotUpper}] | tipSlot=${tipSlot} | feeToProvider=${res.summary.totalFeeToProviderLovelace}`);
    return;
  }

  if (step === 'batch_collect_abd') {
    const keys: Array<'A' | 'B' | 'D'> = ['A', 'B', 'D'];
    const items = [];
    for (const k of keys) {
      const v = state.vaults[k]!;
      const found = await findVaultUtxoByMemberId(provider, v.vaultAddress, scripts.vaultScriptHash, v.memberId);
      if (!found) throw new Error(`Vault ${k} not found`);
      items.push(found);
    }
    const win = computeBatchWindow(items.map((i) => i.vault.nextDueMs), nowMs, CYCLE_MS, tipSlot);
    if (!win.ready) {
      const minReqSlot = posixMsToSlot(win.minLowerMs + TIP_REPLICA_BUFFER_MS);
      const waitClock = Math.max(0, Math.ceil((win.minLowerMs + SAFETY_MS - nowMs) / 1000));
      console.log(
        `[DRY-RUN WAITING] step=${step} | maxDue=${win.maxDue} | tipSlot=${tipSlot} | minRequiredSlot=${minReqSlot} | clockWaitSec=${waitClock}`,
      );
      return;
    }
    const res = await buildBatchCollectTx({
      provider,
      providerWallet: w0.wallet,
      scripts,
      items,
      nowMs,
      tipSlot,
    });
    assertDryRunInvariants(res, tipSlot, win.maxDue, nowMs);
    console.log(`[DRY-RUN OK] ${step} (3 vaults A,B,D) | slotRange=[${res.summary.validitySlotLower}, ${res.summary.validitySlotUpper}] | tipSlot=${tipSlot} | feeToProvider=${res.summary.totalFeeToProviderLovelace}`);
    return;
  }

  // Fallback for earlier steps
  console.log(`[DRY-RUN] Step ${step} ready to build with --send.`);
  void w1;
  void w2;
}

async function main() {
  const isSend = process.argv.includes('--send');
  const mnemonic = process.env.E2E_MNEMONIC?.trim();
  if (!mnemonic) {
    throw new Error('Missing E2E_MNEMONIC in .env');
  }

  const provider = createProviderFromEnv(process.env);
  const w0 = await loadWalletByAccount(mnemonic, 0, provider);
  const w1 = await loadWalletByAccount(mnemonic, 1, provider);
  const w2 = await loadWalletByAccount(mnemonic, 2, provider);

  const [bal0, bal1, bal2] = await Promise.all([
    getAdaBalance(w0.wallet),
    getAdaBalance(w1.wallet),
    getAdaBalance(w2.wallet),
  ]);

  console.log(`Account 0 (Provider): ${w0.address} | ${(Number(bal0) / 1e6).toFixed(2)} tADA`);
  console.log(`Account 1 (Sub 1):    ${w1.address} | ${(Number(bal1) / 1e6).toFixed(2)} tADA`);
  console.log(`Account 2 (Sub 2):    ${w2.address} | ${(Number(bal2) / 1e6).toFixed(2)} tADA`);

  const state = loadState();

  if (!isSend) {
    await runDryRun(state, provider, w0, w1, w2);
    return;
  }

  // Check pending_tx_hash first to avoid duplicate broadcasts
  if (state.pendingTxHash && state.pendingStep) {
    console.log(`Resuming pending tx ${state.pendingTxHash} for step ${state.pendingStep}...`);
    const ok = await waitForTxConfirmation(provider, state.pendingTxHash, 180_000, 5_000);
    if (!ok) {
      throw new Error(`Pending tx ${state.pendingTxHash} not confirmed yet`);
    }
    state.txs[state.pendingStep] = {
      step: state.pendingStep,
      label: state.pendingLabel ?? state.pendingStep,
      txHash: state.pendingTxHash,
      url: `${PREPROD_EXPLORER_TX}${state.pendingTxHash}`,
      timestamp: new Date().toISOString(),
    };
    state.pendingTxHash = undefined;
    state.pendingStep = undefined;
    state.pendingLabel = undefined;
    state.readyAtMs = undefined;
    state.currentStep = nextStepOf(state.currentStep);
    saveState(state);
    console.log(`Confirmed! Next step: ${state.currentStep}`);
    return;
  }

  const step = state.currentStep;
  if (step === 'done') {
    console.log('E2E already completed!');
    return;
  }

  if (state.readyAtMs && Date.now() < state.readyAtMs) {
    const waitSec = Math.ceil((state.readyAtMs - Date.now()) / 1000);
    console.log(`WAITING_UNTIL=${new Date(state.readyAtMs).toISOString()} (${waitSec}s remaining) for step ${step}`);
    return;
  }

  const signAndSubmit = async (
    wallet: typeof w0.wallet,
    unsignedTx: string,
    stepName: string,
    label: string,
    onConfirmed?: () => void,
  ) => {
    const signed = await wallet.signTx(unsignedTx);
    const txHash = await wallet.submitTx(signed);
    state.pendingTxHash = txHash;
    state.pendingStep = stepName;
    state.pendingLabel = label;
    saveState(state);
    console.log(`Submitted ${stepName} (${label}): ${txHash}`);
    const confirmed = await waitForTxConfirmation(provider, txHash, 180_000, 5_000);
    if (!confirmed) {
      throw new Error(`Timeout waiting for ${txHash}`);
    }
    state.txs[stepName] = {
      step: stepName,
      label,
      txHash,
      url: `${PREPROD_EXPLORER_TX}${txHash}`,
      timestamp: new Date().toISOString(),
    };
    if (onConfirmed) onConfirmed();
    state.pendingTxHash = undefined;
    state.pendingStep = undefined;
    state.pendingLabel = undefined;
    state.readyAtMs = undefined;
    state.currentStep = nextStepOf(stepName);
    saveState(state);
    console.log(`Confirmed ${stepName}! Next: ${state.currentStep}`);
  };

  if (step === 'auto_fund') {
    if (bal0 < 350_000_000n) {
      throw new Error(`Account 0 balance too low: ${(Number(bal0) / 1e6).toFixed(2)} tADA (< 350 tADA)`);
    }
    const need1 = bal1 < 100_000_000n;
    const need2 = bal2 < 100_000_000n;
    if (!need1 && !need2) {
      console.log('Account 1 & 2 already funded (>= 100 tADA). Skipping auto_fund.');
      state.currentStep = nextStepOf('auto_fund');
      saveState(state);
      return;
    }
    const utxos = await w0.wallet.getUtxos();
    const txBuilder = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
    if (need1) txBuilder.txOut(w1.address, [{ unit: 'lovelace', quantity: '150000000' }]);
    if (need2) txBuilder.txOut(w2.address, [{ unit: 'lovelace', quantity: '150000000' }]);
    const unsigned = await txBuilder.changeAddress(w0.address).selectUtxosFrom(utxos).complete();
    await signAndSubmit(w0.wallet, unsigned, 'auto_fund', 'Auto-Fund Sub1/Sub2');
    return;
  }

  if (step === 'deploy_oracle') {
    const utxos = await w0.wallet.getUtxos();
    const seedUtxo = utxos.find(
      (u) => BigInt(u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0') >= 5_000_000n,
    );
    if (!seedUtxo) throw new Error('No seed UTxO in Account 0');
    const bp = loadBlueprint();
    const scripts = compileScripts({
      blueprint: bp,
      oracleSeedTxHash: seedUtxo.input.txHash,
      oracleSeedOutputIndex: seedUtxo.input.outputIndex,
      providerAddress: w0.address,
    });
    state.oracleSeedTxHash = seedUtxo.input.txHash;
    state.oracleSeedOutputIndex = seedUtxo.input.outputIndex;
    state.scripts = scripts;
    saveState(state);

    const res = await buildDeployOracleTx({ provider, wallet: w0.wallet, scripts, seedUtxo });
    await signAndSubmit(w0.wallet, res.unsignedTx, 'deploy_oracle', 'Setup: Deploy Oracle');
    return;
  }

  const scripts = state.scripts!;
  if (!scripts) throw new Error('Scripts missing in e2e-state.json');

  if (step === 'register_stake') {
    const res = await buildRegisterStakeTx({ provider, wallet: w0.wallet, scripts });
    await signAndSubmit(w0.wallet, res.unsignedTx, 'register_stake', 'Setup: Register Script Stake');
    return;
  }

  const doSubscribe = async (
    key: 'A' | 'B' | 'C' | 'D',
    accountIndex: 1 | 2,
    prepaidAda: bigint,
    stepName: string,
    label: string,
  ) => {
    const subW = accountIndex === 1 ? w1 : w2;
    const oracle = await findOracleUtxo(provider, scripts.oracleAddress, scripts.oraclePolicyId);
    if (!oracle) throw new Error('Oracle UTxO not found');
    const res = await buildSubscribeTx({
      provider,
      wallet: subW.wallet,
      scripts,
      oracleUtxo: oracle.utxo,
      currentNextId: oracle.nextId,
      prepaidLovelace: prepaidAda * 1_000_000n,
    });
    state.vaults[key] = {
      label: key,
      accountIndex,
      memberId: oracle.nextId,
      vaultAddress: vaultScriptAddress(scripts.vaultScriptCbor, subW.address),
      nextDueMs: res.summary.nextDueMs!,
    };
    saveState(state);
    await signAndSubmit(subW.wallet, res.unsignedTx, stepName, label);
  };

  if (step === 'subscribe_a') return doSubscribe('A', 1, 35n, 'subscribe_a', 'Setup: Subscribe A');
  if (step === 'subscribe_b') return doSubscribe('B', 1, 25n, 'subscribe_b', 'Setup: Subscribe B');
  if (step === 'subscribe_c') return doSubscribe('C', 2, 5n, 'subscribe_c', '[Submit #1] Subscribe C');
  if (step === 'subscribe_d') return doSubscribe('D', 2, 15n, 'subscribe_d', 'Setup: Subscribe D');

  if (step === 'topup_c') {
    const vc = state.vaults.C!;
    const found = await findVaultUtxoByMemberId(provider, vc.vaultAddress, scripts.vaultScriptHash, vc.memberId);
    if (!found) throw new Error('Vault C not found');
    const res = await buildTopUpTx({
      provider,
      wallet: w2.wallet,
      scripts,
      vaultUtxo: found.utxo,
      vault: found.vault,
      addLovelace: 10_000_000n,
    });
    await signAndSubmit(w2.wallet, res.unsignedTx, 'topup_c', '[Submit #2] TopUp C');
    return;
  }

  if (step === 'cancel_c') {
    const vc = state.vaults.C!;
    const found = await findVaultUtxoByMemberId(provider, vc.vaultAddress, scripts.vaultScriptHash, vc.memberId);
    if (!found) throw new Error('Vault C not found');
    const res = await buildCancelTx({
      provider,
      wallet: w2.wallet,
      scripts,
      vaultUtxo: found.utxo,
      vault: found.vault,
    });
    await signAndSubmit(w2.wallet, res.unsignedTx, 'cancel_c', '[Submit #3] Cancel C');
    return;
  }

  if (step === 'charge_a_1' || step === 'charge_a_2') {
    const va = state.vaults.A!;
    const found = await findVaultUtxoByMemberId(provider, va.vaultAddress, scripts.vaultScriptHash, va.memberId);
    if (!found) throw new Error('Vault A not found');
    const tipSlot = await fetchLatestTipSlot(provider);
    const nowMs = Date.now();
    const win = computeChargeWindow(found.vault.nextDueMs, nowMs, CYCLE_MS, tipSlot);
    if (!win.ready) {
      const waitUntil = Math.max(nowMs + 10_000, win.minLowerMs + SAFETY_MS);
      state.readyAtMs = waitUntil;
      saveState(state);
      console.log(`WAITING_UNTIL=${new Date(waitUntil).toISOString()} (${Math.ceil((waitUntil - nowMs) / 1000)}s, tipSlot=${tipSlot}) for ${step}`);
      return;
    }
    const res = await buildChargeTx({
      provider,
      providerWallet: w0.wallet,
      scripts,
      vaultUtxo: found.utxo,
      vault: found.vault,
      nowMs,
      tipSlot,
      baseFee: BASE_FEE_LOVELACE,
    });
    const label = step === 'charge_a_2' ? '[Submit #4] Charge A (Silver 9 ADA)' : 'Charge A (Period 2)';
    await signAndSubmit(w0.wallet, res.unsignedTx, step, label, () => {
      va.nextDueMs = res.summary.nextDueMs!;
    });
    return;
  }

  if (step === 'charge_b_late') {
    const vb = state.vaults.B!;
    const found = await findVaultUtxoByMemberId(provider, vb.vaultAddress, scripts.vaultScriptHash, vb.memberId);
    if (!found) throw new Error('Vault B not found');
    const tipSlot = await fetchLatestTipSlot(provider);
    const nowMs = Date.now();
    // Skip at least 1 cycle so it is genuinely late (>= nextDue + cycle + 20s)
    const lateReadyAt = found.vault.nextDueMs + CYCLE_MS + SAFETY_MS;
    const win = computeChargeWindow(found.vault.nextDueMs, nowMs, CYCLE_MS, tipSlot);
    if (nowMs < lateReadyAt || !win.ready) {
      const waitUntil = Math.max(nowMs + 10_000, lateReadyAt);
      state.readyAtMs = waitUntil;
      saveState(state);
      console.log(`WAITING_UNTIL=${new Date(waitUntil).toISOString()} (${Math.ceil((waitUntil - nowMs) / 1000)}s, tipSlot=${tipSlot}) for ${step}`);
      return;
    }
    const res = await buildChargeTx({
      provider,
      providerWallet: w0.wallet,
      scripts,
      vaultUtxo: found.utxo,
      vault: found.vault,
      nowMs,
      tipSlot,
    });
    await signAndSubmit(w0.wallet, res.unsignedTx, 'charge_b_late', '[Submit #5] Charge B Late', () => {
      vb.nextDueMs = res.summary.nextDueMs!;
    });
    return;
  }

  if (step === 'batch_collect_abd') {
    const keys: Array<'A' | 'B' | 'D'> = ['A', 'B', 'D'];
    const items = [];
    for (const k of keys) {
      const v = state.vaults[k]!;
      const found = await findVaultUtxoByMemberId(provider, v.vaultAddress, scripts.vaultScriptHash, v.memberId);
      if (!found) throw new Error(`Vault ${k} not found`);
      items.push(found);
    }
    const tipSlot = await fetchLatestTipSlot(provider);
    const nowMs = Date.now();
    const win = computeBatchWindow(items.map((i) => i.vault.nextDueMs), nowMs, CYCLE_MS, tipSlot);
    if (!win.ready) {
      const waitUntil = Math.max(nowMs + 10_000, win.minLowerMs + SAFETY_MS);
      state.readyAtMs = waitUntil;
      saveState(state);
      console.log(`WAITING_UNTIL=${new Date(waitUntil).toISOString()} (${Math.ceil((waitUntil - nowMs) / 1000)}s, tipSlot=${tipSlot}) for ${step}`);
      return;
    }
    const res = await buildBatchCollectTx({
      provider,
      providerWallet: w0.wallet,
      scripts,
      items,
      nowMs,
      tipSlot,
    });
    await signAndSubmit(
      w0.wallet,
      res.unsignedTx,
      'batch_collect_abd',
      '[Submit #6] Batch Collect 3 Vaults (A,B,D)',
      () => {
        for (const k of keys) {
          if (state.vaults[k]) {
            state.vaults[k]!.nextDueMs = res.summary.nextDueMs!;
          }
        }
      },
    );
    return;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
