use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}

pub type VaultParams {
  provider: Address,
  cycle: Int,
  base_fee: Int,
  oracle_nft: (PolicyId, AssetName),
}

pub type OracleDatum {
  next_id: Int,
}

pub type VaultState {
  member_id: Int,
  paid_periods: Int,
  next_due: Int,
}

pub type Cip68<a> {
  metadata: Pairs<ByteArray, Data>,
  version: Int,
  extra: a,
}

pub type SpendRedeemer {
  OracleConsume
  TopUp
  Charge
  Cancel
}

pub type MintRedeemer {
  Subscribe
  Burn
}

pub type BatchPair {
  input_index: Int,
  output_index: Int,
}

pub type WithdrawRedeemer {
  pairs: List<BatchPair>,
}
