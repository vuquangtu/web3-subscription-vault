import {
  BlockfrostProvider,
  MeshTxBuilder,
  MeshWallet,
  UTxO,
  deserializeAddress,
  mConStr0,
  resolveSlotNo,
  serializePlutusScript,
} from '@meshsdk/core';
import {
  BASE_FEE_LOVELACE,
  CYCLE_MS,
  MIN_REMAINING_TTL_MS,
  MIN_VAULT_LOVELACE,
  ORACLE_TOKEN_NAME_HEX,
} from './config.js';
import { fetchLatestTipSlot } from './chain.js';
import {
  CompiledScripts,
  MintRedeemers,
  SpendRedeemers,
  cip68VaultDatumData,
  oracleDatumData,
  withdrawRedeemerData,
} from './plutus.js';
import {
  VaultRecord,
  calculateFee,
  cip20Metadata,
  cip68AssetNames,
  computeBatchWindow,
  computeChargeWindow,
  computeSubscribeWindow,
  tierName,
} from './protocol.js';

export interface TxBuildResult {
  unsignedTx: string;
  action: string;
  summary: {
    action: string;
    totalFeeToProviderLovelace?: string;
    vaultCount?: number;
    validitySlotLower?: number;
    validitySlotUpper?: number;
    txLowerMs?: number;
    txUpperMs?: number;
    tipSlot?: number;
    nextDueMs?: number;
  };
}

function makeTxBuilder(provider?: BlockfrostProvider): MeshTxBuilder {
  return new MeshTxBuilder({
    fetcher: provider,
    evaluator: provider,
    verbose: false,
  });
}

function pickCollateral(utxos: UTxO[]): UTxO {
  const pureAda = utxos.find(
    (u) =>
      u.output.amount.length === 1 &&
      u.output.amount[0].unit === 'lovelace' &&
      BigInt(u.output.amount[0].quantity) >= 5_000_000n,
  );
  if (pureAda) return pureAda;
  const anyAda = utxos.find((u) => {
    const lov = u.output.amount.find((a) => a.unit === 'lovelace');
    return lov && BigInt(lov.quantity) >= 5_000_000n;
  });
  if (!anyAda) throw new Error('No suitable collateral UTxO (>= 5 ADA)');
  return anyAda;
}

export function vaultScriptAddress(
  vaultScriptCbor: string,
  subscriberAddress: string,
): string {
  const { stakeCredentialHash } = deserializeAddress(subscriberAddress);
  const res = serializePlutusScript(
    { code: vaultScriptCbor, version: 'V3' },
    stakeCredentialHash || undefined,
    0,
    true,
  );
  return res.address;
}

export async function buildDeployOracleTx(params: {
  provider?: BlockfrostProvider;
  wallet: MeshWallet;
  scripts: CompiledScripts;
  seedUtxo: UTxO;
}): Promise<TxBuildResult> {
  const utxos = await params.wallet.getUtxos();
  const changeAddress = await params.wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const txBuilder = makeTxBuilder(params.provider);

  const oracleAsset = params.scripts.oraclePolicyId + ORACLE_TOKEN_NAME_HEX;

  const unsignedTx = await txBuilder
    .txIn(
      params.seedUtxo.input.txHash,
      params.seedUtxo.input.outputIndex,
      params.seedUtxo.output.amount,
      params.seedUtxo.output.address,
    )
    .mintPlutusScriptV3()
    .mint('1', params.scripts.oraclePolicyId, ORACLE_TOKEN_NAME_HEX)
    .mintingScript(params.scripts.oracleScriptCbor)
    .mintRedeemerValue(mConStr0([]))
    .txOut(params.scripts.oracleAddress, [
      { unit: 'lovelace', quantity: '2000000' },
      { unit: oracleAsset, quantity: '1' },
    ])
    .txOutInlineDatumValue(oracleDatumData(1))
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .metadataValue(674, cip20Metadata('SubscriptionVault: DeployOracle'))
    .complete();

  return {
    unsignedTx,
    action: 'DeployOracle',
    summary: { action: 'DeployOracle' },
  };
}

export async function buildRegisterStakeTx(params: {
  provider?: BlockfrostProvider;
  wallet: MeshWallet;
  scripts: CompiledScripts;
}): Promise<TxBuildResult> {
  const utxos = await params.wallet.getUtxos();
  const changeAddress = await params.wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const txBuilder = makeTxBuilder(params.provider);

  const unsignedTx = await txBuilder
    .registerStakeCertificate(params.scripts.vaultRewardAddress)
    .certificateScript(params.scripts.vaultScriptCbor, 'V3')
    .certificateRedeemerValue(mConStr0([]))
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .metadataValue(674, cip20Metadata('SubscriptionVault: RegisterStake'))
    .complete();

  return {
    unsignedTx,
    action: 'RegisterStake',
    summary: { action: 'RegisterStake' },
  };
}

export async function buildSubscribeTx(params: {
  provider?: BlockfrostProvider;
  wallet: MeshWallet;
  scripts: CompiledScripts;
  oracleUtxo: UTxO;
  currentNextId: number;
  prepaidLovelace: bigint;
  nowMs?: number;
  tipSlot?: number;
  cycleMs?: number;
  baseFee?: bigint;
}): Promise<TxBuildResult> {
  const nowMs = params.nowMs ?? Date.now();
  const cycleMs = params.cycleMs ?? CYCLE_MS;
  const baseFee = params.baseFee ?? BASE_FEE_LOVELACE;
  const tipSlot =
    params.tipSlot ?? (params.provider ? await fetchLatestTipSlot(params.provider) : undefined);
  const { txLower, txUpper, nextDue, remainingTtlMs, ready } = computeSubscribeWindow(
    nowMs,
    cycleMs,
    tipSlot,
  );
  if (!ready) {
    throw new Error(
      `Subscribe window not ready (remaining TTL ${remainingTtlMs}ms < ${MIN_REMAINING_TTL_MS}ms)`,
    );
  }
  const slotLower = Number(resolveSlotNo('preprod', txLower));
  const slotUpper = Number(resolveSlotNo('preprod', txUpper));

  const utxos = await params.wallet.getUtxos();
  const changeAddress = await params.wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const txBuilder = makeTxBuilder(params.provider);

  const oracleAsset = params.scripts.oraclePolicyId + ORACLE_TOKEN_NAME_HEX;
  const { refNameHex, userNameHex } = cip68AssetNames(params.currentNextId);
  const refAsset = params.scripts.vaultScriptHash + refNameHex;
  const userAsset = params.scripts.vaultScriptHash + userNameHex;
  const vaultAddr = vaultScriptAddress(params.scripts.vaultScriptCbor, changeAddress);

  const unsignedTx = await txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      params.oracleUtxo.input.txHash,
      params.oracleUtxo.input.outputIndex,
      params.oracleUtxo.output.amount,
      params.oracleUtxo.output.address,
    )
    .txInInlineDatumPresent()
    .txInRedeemerValue(SpendRedeemers.OracleConsume())
    .txInScript(params.scripts.vaultScriptCbor)
    .mintPlutusScriptV3()
    .mint('1', params.scripts.vaultScriptHash, refNameHex)
    .mintingScript(params.scripts.vaultScriptCbor)
    .mintRedeemerValue(MintRedeemers.Subscribe())
    .mintPlutusScriptV3()
    .mint('1', params.scripts.vaultScriptHash, userNameHex)
    .mintingScript(params.scripts.vaultScriptCbor)
    .mintRedeemerValue(MintRedeemers.Subscribe())
    .txOut(params.scripts.oracleAddress, [
      { unit: 'lovelace', quantity: '2000000' },
      { unit: oracleAsset, quantity: '1' },
    ])
    .txOutInlineDatumValue(oracleDatumData(params.currentNextId + 1))
    .txOut(vaultAddr, [
      { unit: 'lovelace', quantity: params.prepaidLovelace.toString() },
      { unit: refAsset, quantity: '1' },
    ])
    .txOutInlineDatumValue(cip68VaultDatumData(params.currentNextId, 1, nextDue))
    .txOut(params.scripts.providerAddress, [
      { unit: 'lovelace', quantity: baseFee.toString() },
    ])
    .txOut(changeAddress, [
      { unit: 'lovelace', quantity: '2000000' },
      { unit: userAsset, quantity: '1' },
    ])
    .invalidBefore(slotLower)
    .invalidHereafter(slotUpper)
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .metadataValue(674, cip20Metadata(`SubscriptionVault: Subscribe #${params.currentNextId}`))
    .complete();

  return {
    unsignedTx,
    action: 'Subscribe',
    summary: {
      action: 'Subscribe',
      totalFeeToProviderLovelace: baseFee.toString(),
      validitySlotLower: slotLower,
      validitySlotUpper: slotUpper,
      txLowerMs: txLower,
      txUpperMs: txUpper,
      tipSlot,
      nextDueMs: nextDue,
    },
  };
}

export async function buildTopUpTx(params: {
  provider?: BlockfrostProvider;
  wallet: MeshWallet;
  scripts: CompiledScripts;
  vaultUtxo: UTxO;
  vault: VaultRecord;
  addLovelace: bigint;
}): Promise<TxBuildResult> {
  const utxos = await params.wallet.getUtxos();
  const changeAddress = await params.wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const txBuilder = makeTxBuilder(params.provider);

  const { refNameHex } = cip68AssetNames(params.vault.memberId);
  const refAsset = params.scripts.vaultScriptHash + refNameHex;
  const newLovelace = params.vault.lovelace + params.addLovelace;

  const unsignedTx = await txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      params.vaultUtxo.input.txHash,
      params.vaultUtxo.input.outputIndex,
      params.vaultUtxo.output.amount,
      params.vaultUtxo.output.address,
    )
    .txInInlineDatumPresent()
    .txInRedeemerValue(SpendRedeemers.TopUp())
    .txInScript(params.scripts.vaultScriptCbor)
    .txOut(params.vault.address, [
      { unit: 'lovelace', quantity: newLovelace.toString() },
      { unit: refAsset, quantity: '1' },
    ])
    .txOutInlineDatumValue(
      cip68VaultDatumData(
        params.vault.memberId,
        params.vault.paidPeriods,
        params.vault.nextDueMs,
      ),
    )
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .metadataValue(674, cip20Metadata(`SubscriptionVault: TopUp #${params.vault.memberId}`))
    .complete();

  return {
    unsignedTx,
    action: 'TopUp',
    summary: { action: 'TopUp' },
  };
}

export async function buildBatchCollectTx(params: {
  provider?: BlockfrostProvider;
  providerWallet: MeshWallet;
  scripts: CompiledScripts;
  items: Array<{ utxo: UTxO; vault: VaultRecord }>;
  nowMs?: number;
  tipSlot?: number;
  cycleMs?: number;
  baseFee?: bigint;
}): Promise<TxBuildResult> {
  if (params.items.length === 0) {
    throw new Error('No vaults provided for batch collect');
  }

  const nowMs = params.nowMs ?? Date.now();
  const cycleMs = params.cycleMs ?? CYCLE_MS;
  const baseFee = params.baseFee ?? BASE_FEE_LOVELACE;
  const tipSlot =
    params.tipSlot ?? (params.provider ? await fetchLatestTipSlot(params.provider) : undefined);
  const { ready, minLowerMs, tipMs, remainingTtlMs, txLower, txUpper, nextDue } =
    computeBatchWindow(
      params.items.map((i) => i.vault.nextDueMs),
      nowMs,
      cycleMs,
      tipSlot,
    );
  if (!ready) {
    throw new Error(
      `Vaults not ready for charge (now=${nowMs}, tipMs=${tipMs}, minLower=${minLowerMs}, ttl=${remainingTtlMs}ms)`,
    );
  }

  const slotLower = Number(resolveSlotNo('preprod', txLower));
  const slotUpper = Number(resolveSlotNo('preprod', txUpper));

  const utxos = await params.providerWallet.getUtxos();
  const changeAddress = await params.providerWallet.getChangeAddress();
  const providerPkh = deserializeAddress(params.scripts.providerAddress).pubKeyHash;
  const collateral = pickCollateral(utxos);

  // Filter out collateral UTxO from fee-paying inputs if needed, and sort wallet inputs
  // so we know the exact canonical sorted input indices!
  const sortedVaultItems = [...params.items].sort((a, b) => {
    if (a.utxo.input.txHash !== b.utxo.input.txHash) {
      return a.utxo.input.txHash < b.utxo.input.txHash ? -1 : 1;
    }
    return a.utxo.input.outputIndex - b.utxo.input.outputIndex;
  });

  // Pick a non-collateral ADA UTxO from provider wallet to cover tx fee
  const feeUtxo = utxos.find(
    (u) =>
      !(
        u.input.txHash === collateral.input.txHash &&
        u.input.outputIndex === collateral.input.outputIndex
      ) &&
      BigInt(u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0') >=
        5_000_000n,
  ) ?? collateral;

  // All inputs that will be in the tx, sorted canonically by (txHash, outputIndex)
  const allInputs = [
    ...sortedVaultItems.map((i) => i.utxo),
    ...(sortedVaultItems.some(
      (i) =>
        i.utxo.input.txHash === feeUtxo.input.txHash &&
        i.utxo.input.outputIndex === feeUtxo.input.outputIndex,
    )
      ? []
      : [feeUtxo]),
  ].sort((a, b) => {
    if (a.input.txHash !== b.input.txHash) {
      return a.input.txHash < b.input.txHash ? -1 : 1;
    }
    return a.input.outputIndex - b.input.outputIndex;
  });

  const pairs = sortedVaultItems.map((item, outIdx) => {
    const inIdx = allInputs.findIndex(
      (u) =>
        u.input.txHash === item.utxo.input.txHash &&
        u.input.outputIndex === item.utxo.input.outputIndex,
    );
    return { inputIndex: inIdx, outputIndex: outIdx };
  });

  const txBuilder = makeTxBuilder(params.provider);
  let totalFee = 0n;

  for (const item of sortedVaultItems) {
    const newPeriods = item.vault.paidPeriods + 1;
    const fee = calculateFee(newPeriods, baseFee);
    totalFee += fee;
    const outAda = item.vault.lovelace - fee;
    if (outAda < MIN_VAULT_LOVELACE) {
      throw new Error(
        `Vault #${item.vault.memberId} insufficient balance: ${item.vault.lovelace} < ${fee + MIN_VAULT_LOVELACE}`,
      );
    }
    const { refNameHex } = cip68AssetNames(item.vault.memberId);
    const refAsset = params.scripts.vaultScriptHash + refNameHex;

    txBuilder
      .spendingPlutusScriptV3()
      .txIn(
        item.utxo.input.txHash,
        item.utxo.input.outputIndex,
        item.utxo.output.amount,
        item.utxo.output.address,
      )
      .txInInlineDatumPresent()
      .txInRedeemerValue(SpendRedeemers.Charge())
      .txInScript(params.scripts.vaultScriptCbor)
      .txOut(item.vault.address, [
        { unit: 'lovelace', quantity: outAda.toString() },
        { unit: refAsset, quantity: '1' },
      ])
      .txOutInlineDatumValue(
        cip68VaultDatumData(item.vault.memberId, newPeriods, nextDue),
      );
  }

  // Add fee-paying UTxO explicitly (no selectUtxosFrom needed, keeps input indices 100% deterministic!)
  txBuilder.txIn(
    feeUtxo.input.txHash,
    feeUtxo.input.outputIndex,
    feeUtxo.output.amount,
    feeUtxo.output.address,
  );

  // Provider revenue output
  txBuilder.txOut(params.scripts.providerAddress, [
    { unit: 'lovelace', quantity: totalFee.toString() },
  ]);

  const label =
    sortedVaultItems.length === 1
      ? `SubscriptionVault: Charge #${sortedVaultItems[0].vault.memberId} (${tierName(sortedVaultItems[0].vault.paidPeriods + 1)})`
      : `SubscriptionVault: BatchCollect (${sortedVaultItems.length} vaults)`;

  const unsignedTx = await txBuilder
    .withdrawalPlutusScriptV3()
    .withdrawal(params.scripts.vaultRewardAddress, '0')
    .withdrawalScript(params.scripts.vaultScriptCbor)
    .withdrawalRedeemerValue(withdrawRedeemerData(pairs))
    .requiredSignerHash(providerPkh)
    .invalidBefore(slotLower)
    .invalidHereafter(slotUpper)
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .metadataValue(674, cip20Metadata(label))
    .complete();

  return {
    unsignedTx,
    action: sortedVaultItems.length === 1 ? 'Charge' : 'BatchCollect',
    summary: {
      action: sortedVaultItems.length === 1 ? 'Charge' : 'BatchCollect',
      totalFeeToProviderLovelace: totalFee.toString(),
      vaultCount: sortedVaultItems.length,
      validitySlotLower: slotLower,
      validitySlotUpper: slotUpper,
      txLowerMs: txLower,
      txUpperMs: txUpper,
      tipSlot,
      nextDueMs: nextDue,
    },
  };
}

export async function buildChargeTx(params: {
  provider?: BlockfrostProvider;
  providerWallet: MeshWallet;
  scripts: CompiledScripts;
  vaultUtxo: UTxO;
  vault: VaultRecord;
  nowMs?: number;
  tipSlot?: number;
  cycleMs?: number;
  baseFee?: bigint;
}): Promise<TxBuildResult> {
  const tipSlot =
    params.tipSlot ?? (params.provider ? await fetchLatestTipSlot(params.provider) : undefined);
  const { ready, minLowerMs, tipMs, remainingTtlMs } = computeChargeWindow(
    params.vault.nextDueMs,
    params.nowMs ?? Date.now(),
    params.cycleMs ?? CYCLE_MS,
    tipSlot,
  );
  if (!ready) {
    throw new Error(
      `Vault not ready for charge (tipMs=${tipMs}, minLower=${minLowerMs}, ttl=${remainingTtlMs}ms)`,
    );
  }
  return buildBatchCollectTx({
    provider: params.provider,
    providerWallet: params.providerWallet,
    scripts: params.scripts,
    items: [{ utxo: params.vaultUtxo, vault: params.vault }],
    nowMs: params.nowMs,
    tipSlot,
    cycleMs: params.cycleMs,
    baseFee: params.baseFee,
  });
}

export async function buildCancelTx(params: {
  provider?: BlockfrostProvider;
  wallet: MeshWallet;
  scripts: CompiledScripts;
  vaultUtxo: UTxO;
  vault: VaultRecord;
}): Promise<TxBuildResult> {
  const utxos = await params.wallet.getUtxos();
  const changeAddress = await params.wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const txBuilder = makeTxBuilder(params.provider);

  const { refNameHex, userNameHex } = cip68AssetNames(params.vault.memberId);
  const userAsset = params.scripts.vaultScriptHash + userNameHex;
  const userNftUtxo = utxos.find((u) =>
    u.output.amount.some((a) => a.unit === userAsset && a.quantity === '1'),
  );
  if (!userNftUtxo) {
    throw new Error(`Wallet does not hold User NFT (222) for Member #${params.vault.memberId}`);
  }

  const unsignedTx = await txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      params.vaultUtxo.input.txHash,
      params.vaultUtxo.input.outputIndex,
      params.vaultUtxo.output.amount,
      params.vaultUtxo.output.address,
    )
    .txInInlineDatumPresent()
    .txInRedeemerValue(SpendRedeemers.Cancel())
    .txInScript(params.scripts.vaultScriptCbor)
    .txIn(
      userNftUtxo.input.txHash,
      userNftUtxo.input.outputIndex,
      userNftUtxo.output.amount,
      userNftUtxo.output.address,
    )
    .mintPlutusScriptV3()
    .mint('-1', params.scripts.vaultScriptHash, refNameHex)
    .mintingScript(params.scripts.vaultScriptCbor)
    .mintRedeemerValue(MintRedeemers.Burn())
    .mintPlutusScriptV3()
    .mint('-1', params.scripts.vaultScriptHash, userNameHex)
    .mintingScript(params.scripts.vaultScriptCbor)
    .mintRedeemerValue(MintRedeemers.Burn())
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .metadataValue(674, cip20Metadata(`SubscriptionVault: Cancel #${params.vault.memberId}`))
    .complete();

  return {
    unsignedTx,
    action: 'Cancel',
    summary: { action: 'Cancel' },
  };
}
