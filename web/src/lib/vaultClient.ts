import {
  BlockfrostProvider,
  BrowserWallet,
  MeshTxBuilder,
  UTxO,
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
  resolveSlotNo,
  serializePlutusScript,
  serializeRewardAddress,
} from '@meshsdk/core';
import blueprint from '../../../onchain/plutus.json';
import {
  BASE_FEE_LOVELACE,
  CIP68_REF_PREFIX,
  CIP68_USER_PREFIX,
  CYCLE_MS,
  MIN_VAULT_LOVELACE,
  ORACLE_TOKEN_NAME_HEX,
  toHexUtf8,
} from '../../../offchain/src/config';
import {
  TierName,
  VaultStatus,
  calculateFee,
  cip68AssetNames,
  classifyVaultStatus as sharedClassifyVaultStatus,
  computeBatchWindow,
  computeSubscribeWindow,
  discountPercent,
  tierName,
} from '../../../offchain/src/protocol';

export {
  BASE_FEE_LOVELACE,
  CIP68_REF_PREFIX,
  CIP68_USER_PREFIX,
  CYCLE_MS,
  MIN_VAULT_LOVELACE,
  ORACLE_TOKEN_NAME_HEX,
  calculateFee,
  discountPercent,
  tierName,
};
export type { TierName, VaultStatus };

export interface VaultItem {
  txHash: string;
  outputIndex: number;
  address: string;
  lovelace: string;
  memberId: number;
  paidPeriods: number;
  nextDueMs: number;
  plutusData: string;
  amount: Array<{ unit: string; quantity: string }>;
}

export function classifyVaultStatus(v: VaultItem, nowMs: number): VaultStatus {
  return sharedClassifyVaultStatus(
    {
      lovelace: BigInt(v.lovelace),
      paidPeriods: v.paidPeriods,
      nextDueMs: v.nextDueMs,
    },
    nowMs,
  );
}

export function formatAda(lovelace: string | bigint): string {
  return (Number(lovelace) / 1_000_000).toFixed(2);
}

export function isSamePaymentKey(addrA: string, addrB: string): boolean {
  try {
    return deserializeAddress(addrA).pubKeyHash === deserializeAddress(addrB).pubKeyHash;
  } catch {
    return false;
  }
}

function extractRawError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) {
    const causeMsg = err.cause ? ` ${extractRawError(err.cause)}` : '';
    return `${err.message}${causeMsg}`.trim();
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    const parts = [rec.info, rec.message, rec.error, rec.cause]
      .filter((v) => v !== undefined && v !== null)
      .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
    if (parts.length > 0) return parts.join(' ');
    try {
      return JSON.stringify(err);
    } catch {
      return 'Unknown error';
    }
  }
  return 'Unknown error';
}

export function formatTxError(err: unknown): string {
  const raw = extractRawError(err).trim();
  const lower = raw.toLowerCase();

  if (
    lower.includes('unknown transaction input') ||
    lower.includes('badinputs') ||
    lower.includes('3010') ||
    lower.includes('valueNotConservedUTxO'.toLowerCase())
  ) {
    return 'Dữ liệu UTxO vừa thay đổi hoặc đang chờ mạng Preprod đồng bộ block mới (~20 giây). Vui lòng bấm "Làm mới dữ liệu" rồi thử lại.';
  }
  if (lower.includes('can only sign partially') || lower.includes('partial')) {
    return 'Ví CIP-30 từ chối ký toàn phần cho UTxO hợp đồng. Hệ thống yêu cầu ký một phần (partial sign) — vui lòng kiểm tra lại đúng ví và thử lại.';
  }
  if (
    lower.includes('missingvkeywitnesses') ||
    lower.includes('requiredsigner') ||
    lower.includes('missingrequired')
  ) {
    return 'Chữ ký ví không khớp quyền thực thi. Vui lòng chuyển sang đúng ví Provider (khi thu phí) hoặc đúng ví giữ thẻ Member 222 (khi hủy gói).';
  }
  if (lower.includes('outsidevalidityintervalutxo') || lower.includes('validity interval')) {
    return 'Giao dịch nằm ngoài khung thời gian hợp lệ của block Preprod hiện tại. Vui lòng thử lại để đồng bộ slot mới nhất.';
  }
  if (
    lower.includes('user declined') ||
    lower.includes('declined') ||
    lower.includes('rejected') ||
    lower.includes('user cancel')
  ) {
    return 'Bạn đã hủy yêu cầu ký giao dịch trên ví CIP-30.';
  }
  if (lower.includes('collateral')) {
    return 'Ví chưa có UTxO Collateral hợp lệ (cần ít nhất 1 UTxO >= 5 tADA). Vui lòng bật Collateral trong cài đặt ví CIP-30.';
  }
  if (
    lower.includes('utxo balance insufficient') ||
    lower.includes('not enough ada') ||
    lower.includes('insufficient')
  ) {
    return 'Số dư tADA khả dụng trong ví không đủ để thực hiện giao dịch và trả phí mạng.';
  }
  if (raw && !raw.includes('{') && raw.length < 220) {
    return raw;
  }
  return 'Giao dịch không thành công trên mạng Preprod. Vui lòng bấm "Làm mới dữ liệu" và kiểm tra lại ví/số dư.';
}

export function cip68Names(memberId: number) {
  return cip68AssetNames(memberId);
}

export function cip68Datum(memberId: number, paidPeriods: number, nextDueMs: number) {
  return mConStr0([
    new Map<string, string | number>([
      [toHexUtf8('name'), toHexUtf8(`Member #${memberId}`)],
      [toHexUtf8('tier'), toHexUtf8(tierName(paidPeriods))],
      [toHexUtf8('periods'), paidPeriods],
      [toHexUtf8('image'), toHexUtf8('ipfs://sv-card')],
    ]),
    1,
    mConStr0([memberId, paidPeriods, nextDueMs]),
  ]);
}

export function compileVaultScripts(params: {
  oracleSeedTxHash: string;
  oracleSeedOutputIndex: number;
  providerAddress: string;
}) {
  const oracleVal = blueprint.validators.find((v) =>
    v.title.startsWith('oracle_nft.oracle_nft.mint'),
  );
  const vaultVal = blueprint.validators.find((v) =>
    v.title.startsWith('subscription_vault.subscription_vault.spend'),
  );
  if (!oracleVal || !vaultVal) {
    throw new Error('Blueprint validators missing');
  }

  const oracleScriptCbor = applyParamsToScript(oracleVal.compiledCode, [
    mOutputReference(params.oracleSeedTxHash, params.oracleSeedOutputIndex),
  ]);
  const oraclePolicyId = resolveScriptHash(oracleScriptCbor, 'V3');

  const prov = deserializeAddress(params.providerAddress);
  const provAddrData = prov.stakeCredentialHash
    ? mConStr0([
        mConStr0([prov.pubKeyHash]),
        mConStr0([mConStr0([mConStr0([prov.stakeCredentialHash])])]),
      ])
    : mConStr0([mConStr0([prov.pubKeyHash]), mConStr1([])]);

  const vaultParamsData = mConStr0([
    provAddrData,
    CYCLE_MS,
    Number(BASE_FEE_LOVELACE),
    mTuple(oraclePolicyId, ORACLE_TOKEN_NAME_HEX),
  ]);

  const vaultScriptCbor = applyParamsToScript(vaultVal.compiledCode, [vaultParamsData]);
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

export function createProxyProvider(): BlockfrostProvider {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return new BlockfrostProvider(`${origin}/api/blockfrost`);
}

export async function fetchLatestTipSlotViaProxy(): Promise<number> {
  const res = await fetch('/api/blockfrost/blocks/latest', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Không thể đọc block mới nhất từ Preprod (${res.status}).`);
  }
  const data = (await res.json()) as { slot?: number };
  const slot = Number(data.slot);
  if (!Number.isFinite(slot) || slot <= 0) {
    throw new Error('Dữ liệu tipSlot từ /blocks/latest không hợp lệ.');
  }
  return slot;
}

function pickCollateral(utxos: UTxO[]): UTxO {
  const pure = utxos.find(
    (u) =>
      u.output.amount.length === 1 &&
      u.output.amount[0].unit === 'lovelace' &&
      BigInt(u.output.amount[0].quantity) >= 5_000_000n,
  );
  if (pure) return pure;
  const anyAda = utxos.find(
    (u) =>
      BigInt(u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0') >=
      BigInt(5_000_000),
  );
  if (!anyAda) throw new Error('Ví cần ít nhất 1 UTxO >= 5 tADA làm Collateral.');
  return anyAda;
}

export async function submitSubscribe(
  wallet: BrowserWallet,
  scripts: ReturnType<typeof compileVaultScripts>,
  prepaidAda: number,
): Promise<string> {
  if (!Number.isFinite(prepaidAda) || prepaidAda < 2) {
    throw new Error('Ngân sách nạp vào Vault tối thiểu là 2 tADA.');
  }
  const provider = createProxyProvider();
  const oracleAsset = scripts.oraclePolicyId + ORACLE_TOKEN_NAME_HEX;
  const oracleUtxos = await provider.fetchAddressUTxOs(scripts.oracleAddress, oracleAsset);
  if (!oracleUtxos.length || !oracleUtxos[0].output.plutusData) {
    throw new Error('Không tìm thấy Oracle UTxO trên Preprod.');
  }
  const oracleUtxo = oracleUtxos[0];
  const { deserializeDatum } = await import('@meshsdk/core');
  const nextId = Number(deserializeDatum(oracleUtxo.output.plutusData!).fields[0].int);

  const tipSlot = await fetchLatestTipSlotViaProxy();
  const { txLower, txUpper, nextDue, ready, remainingTtlMs } = computeSubscribeWindow(
    Date.now(),
    CYCLE_MS,
    tipSlot,
  );
  if (!ready) {
    throw new Error(
      `Block Preprod đang trễ (TTL còn ${Math.floor(remainingTtlMs / 1000)}s < 60s). Vui lòng thử lại sau vài giây.`,
    );
  }
  const slotLower = Number(resolveSlotNo('preprod', txLower));
  const slotUpper = Number(resolveSlotNo('preprod', txUpper));

  const utxos = await wallet.getUtxos();
  const changeAddress = await wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const { stakeCredentialHash } = deserializeAddress(changeAddress);
  const vaultAddr = serializePlutusScript(
    { code: scripts.vaultScriptCbor, version: 'V3' },
    stakeCredentialHash || undefined,
    0,
    true,
  ).address;

  const { refNameHex, userNameHex } = cip68Names(nextId);
  const refAsset = scripts.vaultScriptHash + refNameHex;
  const userAsset = scripts.vaultScriptHash + userNameHex;

  const txBuilder = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  const unsigned = await txBuilder
    .spendingPlutusScriptV3()
    .txIn(
      oracleUtxo.input.txHash,
      oracleUtxo.input.outputIndex,
      oracleUtxo.output.amount,
      oracleUtxo.output.address,
    )
    .txInInlineDatumPresent()
    .txInRedeemerValue(mConStr0([]))
    .txInScript(scripts.vaultScriptCbor)
    .mintPlutusScriptV3()
    .mint('1', scripts.vaultScriptHash, refNameHex)
    .mintingScript(scripts.vaultScriptCbor)
    .mintRedeemerValue(mConStr0([]))
    .mintPlutusScriptV3()
    .mint('1', scripts.vaultScriptHash, userNameHex)
    .mintingScript(scripts.vaultScriptCbor)
    .mintRedeemerValue(mConStr0([]))
    .txOut(scripts.oracleAddress, [
      { unit: 'lovelace', quantity: '2000000' },
      { unit: oracleAsset, quantity: '1' },
    ])
    .txOutInlineDatumValue(mConStr0([nextId + 1]))
    .txOut(vaultAddr, [
      { unit: 'lovelace', quantity: String(BigInt(Math.round(prepaidAda * 1_000_000))) },
      { unit: refAsset, quantity: '1' },
    ])
    .txOutInlineDatumValue(cip68Datum(nextId, 1, nextDue))
    .txOut(scripts.providerAddress, [{ unit: 'lovelace', quantity: BASE_FEE_LOVELACE.toString() }])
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
    .metadataValue(674, { msg: [`SubscriptionVault: Subscribe #${nextId}`] })
    .complete();

  const signed = await wallet.signTx(unsigned, true);
  return wallet.submitTx(signed);
}

export async function submitTopUp(
  wallet: BrowserWallet,
  scripts: ReturnType<typeof compileVaultScripts>,
  vault: VaultItem,
  addAda: number,
): Promise<string> {
  if (!Number.isFinite(addAda) || addAda < 1) {
    throw new Error('Số lượng nạp thêm tối thiểu là 1 tADA.');
  }
  const provider = createProxyProvider();
  const utxos = await wallet.getUtxos();
  const changeAddress = await wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const { refNameHex } = cip68Names(vault.memberId);
  const refAsset = scripts.vaultScriptHash + refNameHex;
  const newLovelace = BigInt(vault.lovelace) + BigInt(Math.round(addAda * 1_000_000));

  const txBuilder = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  const unsigned = await txBuilder
    .spendingPlutusScriptV3()
    .txIn(vault.txHash, vault.outputIndex, vault.amount, vault.address)
    .txInInlineDatumPresent()
    .txInRedeemerValue(mConStr1([]))
    .txInScript(scripts.vaultScriptCbor)
    .txOut(vault.address, [
      { unit: 'lovelace', quantity: newLovelace.toString() },
      { unit: refAsset, quantity: '1' },
    ])
    .txOutInlineDatumValue(cip68Datum(vault.memberId, vault.paidPeriods, vault.nextDueMs))
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .metadataValue(674, { msg: [`SubscriptionVault: TopUp #${vault.memberId}`] })
    .complete();

  const signed = await wallet.signTx(unsigned, true);
  return wallet.submitTx(signed);
}

export async function submitCancel(
  wallet: BrowserWallet,
  scripts: ReturnType<typeof compileVaultScripts>,
  vault: VaultItem,
): Promise<string> {
  const provider = createProxyProvider();
  const utxos = await wallet.getUtxos();
  const changeAddress = await wallet.getChangeAddress();
  const collateral = pickCollateral(utxos);
  const { refNameHex, userNameHex } = cip68Names(vault.memberId);
  const userAsset = scripts.vaultScriptHash + userNameHex;
  const userNft = utxos.find((u) =>
    u.output.amount.some((a) => a.unit === userAsset && a.quantity === '1'),
  );
  if (!userNft) {
    throw new Error(`Ví hiện tại không giữ thẻ User NFT (222) của Member #${vault.memberId}`);
  }

  const txBuilder = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  const unsigned = await txBuilder
    .spendingPlutusScriptV3()
    .txIn(vault.txHash, vault.outputIndex, vault.amount, vault.address)
    .txInInlineDatumPresent()
    .txInRedeemerValue(mConStr3([]))
    .txInScript(scripts.vaultScriptCbor)
    .txIn(
      userNft.input.txHash,
      userNft.input.outputIndex,
      userNft.output.amount,
      userNft.output.address,
    )
    .mintPlutusScriptV3()
    .mint('-1', scripts.vaultScriptHash, refNameHex)
    .mintingScript(scripts.vaultScriptCbor)
    .mintRedeemerValue(mConStr1([]))
    .mintPlutusScriptV3()
    .mint('-1', scripts.vaultScriptHash, userNameHex)
    .mintingScript(scripts.vaultScriptCbor)
    .mintRedeemerValue(mConStr1([]))
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .metadataValue(674, { msg: [`SubscriptionVault: Cancel #${vault.memberId}`] })
    .complete();

  const signed = await wallet.signTx(unsigned, true);
  return wallet.submitTx(signed);
}

export async function submitBatchCollect(
  wallet: BrowserWallet,
  scripts: ReturnType<typeof compileVaultScripts>,
  vaults: VaultItem[],
): Promise<string> {
  if (vaults.length === 0) throw new Error('Không có gói nào để thu phí.');
  const tipSlot = await fetchLatestTipSlotViaProxy();
  const { ready, txLower, txUpper, nextDue, remainingTtlMs } = computeBatchWindow(
    vaults.map((v) => v.nextDueMs),
    Date.now(),
    CYCLE_MS,
    tipSlot,
  );
  if (!ready) {
    throw new Error(
      `Chưa đủ điều kiện thu phí (cần qua hạn +20s, tipSlot vượt hạn +5s, và TTL còn >= 60s; hiện TTL=${Math.floor(remainingTtlMs / 1000)}s).`,
    );
  }
  const slotLower = Number(resolveSlotNo('preprod', txLower));
  const slotUpper = Number(resolveSlotNo('preprod', txUpper));

  const provider = createProxyProvider();
  const utxos = await wallet.getUtxos();
  const changeAddress = await wallet.getChangeAddress();
  const providerPkh = deserializeAddress(scripts.providerAddress).pubKeyHash;
  if (deserializeAddress(changeAddress).pubKeyHash !== providerPkh) {
    throw new Error(
      'Ví đang kết nối không khớp với Provider Address. Vui lòng chuyển sang đúng ví Nhà cung cấp (Provider) để thu phí.',
    );
  }
  const collateral = pickCollateral(utxos);
  const feeUtxo =
    utxos.find(
      (u) =>
        !(
          u.input.txHash === collateral.input.txHash &&
          u.input.outputIndex === collateral.input.outputIndex
        ) &&
        BigInt(u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0') >=
          BigInt(5_000_000),
    ) ?? collateral;

  const sortedVaults = [...vaults].sort((a, b) =>
    a.txHash !== b.txHash ? (a.txHash < b.txHash ? -1 : 1) : a.outputIndex - b.outputIndex,
  );
  const allInputs = [
    ...sortedVaults.map((v) => ({ txHash: v.txHash, outputIndex: v.outputIndex })),
    { txHash: feeUtxo.input.txHash, outputIndex: feeUtxo.input.outputIndex },
  ].sort((a, b) =>
    a.txHash !== b.txHash ? (a.txHash < b.txHash ? -1 : 1) : a.outputIndex - b.outputIndex,
  );

  const pairs = sortedVaults.map((v, outIdx) => {
    const inIdx = allInputs.findIndex(
      (u) => u.txHash === v.txHash && u.outputIndex === v.outputIndex,
    );
    return mConStr0([inIdx, outIdx]);
  });

  const txBuilder = new MeshTxBuilder({ fetcher: provider, evaluator: provider });
  let totalFee = BigInt(0);
  for (const v of sortedVaults) {
    const newPeriods = v.paidPeriods + 1;
    const fee = calculateFee(newPeriods);
    totalFee += fee;
    const outAda = BigInt(v.lovelace) - fee;
    if (outAda < MIN_VAULT_LOVELACE) {
      throw new Error(`Vault Member #${v.memberId} không còn đủ 2 tADA tối thiểu sau khi trừ phí.`);
    }
    const { refNameHex } = cip68Names(v.memberId);
    const refAsset = scripts.vaultScriptHash + refNameHex;
    txBuilder
      .spendingPlutusScriptV3()
      .txIn(v.txHash, v.outputIndex, v.amount, v.address)
      .txInInlineDatumPresent()
      .txInRedeemerValue(mConStr2([]))
      .txInScript(scripts.vaultScriptCbor)
      .txOut(v.address, [
        { unit: 'lovelace', quantity: outAda.toString() },
        { unit: refAsset, quantity: '1' },
      ])
      .txOutInlineDatumValue(cip68Datum(v.memberId, newPeriods, nextDue));
  }

  txBuilder
    .txIn(
      feeUtxo.input.txHash,
      feeUtxo.input.outputIndex,
      feeUtxo.output.amount,
      feeUtxo.output.address,
    )
    .txOut(scripts.providerAddress, [{ unit: 'lovelace', quantity: totalFee.toString() }])
    .withdrawalPlutusScriptV3()
    .withdrawal(scripts.vaultRewardAddress, '0')
    .withdrawalScript(scripts.vaultScriptCbor)
    .withdrawalRedeemerValue(mConStr0([pairs]))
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
    .metadataValue(674, {
      msg: [
        sortedVaults.length === 1
          ? `SubscriptionVault: Charge #${sortedVaults[0].memberId}`
          : `SubscriptionVault: BatchCollect (${sortedVaults.length} vaults)`,
      ],
    });

  const unsigned = await txBuilder.complete();
  const signed = await wallet.signTx(unsigned, true);
  return wallet.submitTx(signed);
}
