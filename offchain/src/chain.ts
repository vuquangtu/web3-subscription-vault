import { BlockfrostProvider, UTxO, deserializeDatum } from '@meshsdk/core';
import { CIP68_REF_PREFIX, ORACLE_TOKEN_NAME_HEX, toHexUtf8 } from './config.js';
import { VaultRecord, tierName } from './protocol.js';

export function parseOracleNextId(plutusDataHex: string): number {
  const d = deserializeDatum(plutusDataHex);
  return Number(d.fields[0].int);
}

export function parseVaultFromUtxo(
  utxo: UTxO,
  vaultScriptHash: string,
): VaultRecord | null {
  const refAsset = utxo.output.amount.find(
    (a) =>
      a.unit.startsWith(vaultScriptHash + CIP68_REF_PREFIX) &&
      a.quantity === '1',
  );
  if (!refAsset || !utxo.output.plutusData) return null;

  const d = deserializeDatum(utxo.output.plutusData);
  const extra = d.fields[2];
  const memberId = Number(extra.fields[0].int);
  const paidPeriods = Number(extra.fields[1].int);
  const nextDueMs = Number(extra.fields[2].int);
  const lovelace = BigInt(
    utxo.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0',
  );

  return {
    txHash: utxo.input.txHash,
    outputIndex: utxo.input.outputIndex,
    address: utxo.output.address,
    lovelace,
    memberId,
    paidPeriods,
    nextDueMs,
    tier: tierName(paidPeriods),
  };
}

export async function findOracleUtxo(
  provider: BlockfrostProvider,
  oracleAddress: string,
  oraclePolicyId: string,
): Promise<{ utxo: UTxO; nextId: number } | null> {
  const oracleAsset = oraclePolicyId + ORACLE_TOKEN_NAME_HEX;
  const utxos = await provider.fetchAddressUTxOs(oracleAddress, oracleAsset);
  if (!utxos || utxos.length === 0) return null;
  const utxo = utxos[0];
  if (!utxo.output.plutusData) return null;
  return { utxo, nextId: parseOracleNextId(utxo.output.plutusData) };
}

export async function findVaultUtxoByMemberId(
  provider: BlockfrostProvider,
  vaultAddress: string,
  vaultScriptHash: string,
  memberId: number,
): Promise<{ utxo: UTxO; vault: VaultRecord } | null> {
  const suffixHex = toHexUtf8(String(memberId));
  const refAsset = vaultScriptHash + CIP68_REF_PREFIX + suffixHex;
  const utxos = await provider.fetchAddressUTxOs(vaultAddress, refAsset);
  if (!utxos || utxos.length === 0) return null;
  const utxo = utxos[0];
  const vault = parseVaultFromUtxo(utxo, vaultScriptHash);
  if (!vault) return null;
  return { utxo, vault };
}

export async function fetchLatestTipSlot(
  provider: BlockfrostProvider,
): Promise<number> {
  const axiosInst = (
    provider as unknown as {
      _axiosInstance?: { get: (path: string) => Promise<{ data?: { slot?: number } }> };
    }
  )._axiosInstance;
  if (!axiosInst) {
    throw new Error('BlockfrostProvider axios instance unavailable for /blocks/latest');
  }
  const res = await axiosInst.get('/blocks/latest');
  const slot = Number(res.data?.slot);
  if (!Number.isFinite(slot) || slot <= 0) {
    throw new Error(`Invalid tip slot from /blocks/latest: ${res.data?.slot}`);
  }
  return slot;
}

export async function waitForTxConfirmation(
  provider: BlockfrostProvider,
  txHash: string,
  timeoutMs: number = 180_000,
  intervalMs: number = 5_000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const info = await provider.fetchTxInfo(txHash);
      if (info && info.hash === txHash) {
        return true;
      }
    } catch {
      // Not yet indexed
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

export async function fetchTxFeeAndExUnits(
  provider: BlockfrostProvider,
  txHash: string,
): Promise<{
  txHash: string;
  feeLovelace: string;
  txSize: number;
  cpuSteps: number;
  memUnits: number;
}> {
  const info = await provider.fetchTxInfo(txHash);
  const axiosInst = (
    provider as unknown as {
      _axiosInstance?: { get: (path: string) => Promise<{ data: Array<{ unit_steps?: string; unit_mem?: string }> }> };
    }
  )._axiosInstance;
  let cpuSteps = 0;
  let memUnits = 0;
  if (axiosInst) {
    try {
      const res = await axiosInst.get(`/txs/${txHash}/redeemers`);
      for (const r of res.data ?? []) {
        cpuSteps += Number(r.unit_steps ?? 0);
        memUnits += Number(r.unit_mem ?? 0);
      }
    } catch {
      // Ignore if redeemers endpoint unavailable
    }
  }
  return {
    txHash,
    feeLovelace: String((info as unknown as { fees?: string }).fees ?? '0'),
    txSize: Number((info as unknown as { size?: number }).size ?? 0),
    cpuSteps,
    memUnits,
  };
}
