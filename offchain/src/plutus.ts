import fs from 'node:fs';
import path from 'node:path';
import {
  applyParamsToScript,
  deserializeAddress,
  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  mOutputReference,
  mTuple,
  resolvePlutusScriptAddress,
  resolveScriptHash,
  serializeRewardAddress,
} from '@meshsdk/core';
import {
  BASE_FEE_LOVELACE,
  CYCLE_MS,
  ORACLE_TOKEN_NAME_HEX,
} from './config.js';
import { tierName } from './protocol.js';

export interface BlueprintValidator {
  title: string;
  compiledCode: string;
  hash: string;
}

export interface Blueprint {
  validators: BlueprintValidator[];
}

export function loadBlueprint(blueprintPath?: string): Blueprint {
  const candidates = [
    blueprintPath,
    path.resolve(process.cwd(), '../onchain/plutus.json'),
    path.resolve(process.cwd(), 'onchain/plutus.json'),
  ].filter(Boolean) as string[];

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8')) as Blueprint;
    }
  }
  throw new Error(`plutus.json not found in: ${candidates.join(', ')}`);
}

export interface CompiledScripts {
  oraclePolicyId: string;
  oracleScriptCbor: string;
  vaultScriptCbor: string;
  vaultScriptHash: string;
  vaultRewardAddress: string;
  oracleAddress: string;
  providerAddress: string;
}

export function compileScripts(params: {
  blueprint: Blueprint;
  oracleSeedTxHash: string;
  oracleSeedOutputIndex: number;
  providerAddress: string;
  cycleMs?: number;
  baseFee?: bigint;
}): CompiledScripts {
  const oracleVal = params.blueprint.validators.find((v) =>
    v.title.startsWith('oracle_nft.oracle_nft.mint'),
  );
  const vaultVal = params.blueprint.validators.find((v) =>
    v.title.startsWith('subscription_vault.subscription_vault.spend'),
  );
  if (!oracleVal || !vaultVal) {
    throw new Error('Required validators not found in plutus.json');
  }

  const oracleScriptCbor = applyParamsToScript(oracleVal.compiledCode, [
    mOutputReference(params.oracleSeedTxHash, params.oracleSeedOutputIndex),
  ]);
  const oraclePolicyId = resolveScriptHash(oracleScriptCbor, 'V3');

  const provDecoded = deserializeAddress(params.providerAddress);
  const provAddrData = provDecoded.stakeCredentialHash
    ? mConStr0([
        mConStr0([provDecoded.pubKeyHash]),
        mConStr0([mConStr0([mConStr0([provDecoded.stakeCredentialHash])])]),
      ])
    : mConStr0([mConStr0([provDecoded.pubKeyHash]), mConStr1([])]);

  const cycle = params.cycleMs ?? CYCLE_MS;
  const baseFee = Number(params.baseFee ?? BASE_FEE_LOVELACE);

  const vaultParamsData = mConStr0([
    provAddrData,
    cycle,
    baseFee,
    mTuple(oraclePolicyId, ORACLE_TOKEN_NAME_HEX),
  ]);

  const vaultScriptCbor = applyParamsToScript(vaultVal.compiledCode, [
    vaultParamsData,
  ]);
  const vaultScriptHash = resolveScriptHash(vaultScriptCbor, 'V3');
  const vaultRewardAddress = serializeRewardAddress(vaultScriptHash, true, 0);
  const oracleAddress = resolvePlutusScriptAddress(
    { code: vaultScriptCbor, version: 'V3' },
    0,
  );

  return {
    oraclePolicyId,
    oracleScriptCbor,
    vaultScriptCbor,
    vaultScriptHash,
    vaultRewardAddress,
    oracleAddress,
    providerAddress: params.providerAddress,
  };
}

export function oracleDatumData(nextId: number) {
  return mConStr0([nextId]);
}

export function cip68VaultDatumData(
  memberId: number,
  paidPeriods: number,
  nextDueMs: number,
) {
  const nameHex = Buffer.from(`Member #${memberId}`, 'utf8').toString('hex');
  const tierHex = Buffer.from(tierName(paidPeriods), 'utf8').toString('hex');
  const imgHex = Buffer.from('ipfs://sv-card', 'utf8').toString('hex');
  const nameKey = Buffer.from('name', 'utf8').toString('hex');
  const tierKey = Buffer.from('tier', 'utf8').toString('hex');
  const periodsKey = Buffer.from('periods', 'utf8').toString('hex');
  const imageKey = Buffer.from('image', 'utf8').toString('hex');

  return mConStr0([
    new Map<string, string | number>([
      [nameKey, nameHex],
      [tierKey, tierHex],
      [periodsKey, paidPeriods],
      [imageKey, imgHex],
    ]),
    1,
    mConStr0([memberId, paidPeriods, nextDueMs]),
  ]);
}

export const SpendRedeemers = {
  OracleConsume: () => mConStr0([]),
  TopUp: () => mConStr1([]),
  Charge: () => mConStr2([]),
  Cancel: () => mConStr3([]),
};

export const MintRedeemers = {
  Subscribe: () => mConStr0([]),
  Burn: () => mConStr1([]),
};

export function withdrawRedeemerData(
  pairs: Array<{ inputIndex: number; outputIndex: number }>,
) {
  return mConStr0([
    pairs.map((p) => mConStr0([p.inputIndex, p.outputIndex])),
  ]);
}
