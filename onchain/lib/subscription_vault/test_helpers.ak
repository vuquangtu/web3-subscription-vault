use aiken/interval
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Value, add, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use subscription_vault/types.{
  Cip68, OracleDatum, VaultParams, VaultState,
}
use subscription_vault/utils.{cip68_ref_name, cip68_user_name, tier_name, int_to_bytes}
use aiken/primitive/bytearray

pub const provider_pkh: ByteArray =
  #"00000000000000000000000000000000000000000000000000000001"

pub const sub1_pkh: ByteArray =
  #"00000000000000000000000000000000000000000000000000000002"

pub const sub2_pkh: ByteArray =
  #"00000000000000000000000000000000000000000000000000000003"

pub const oracle_policy: ByteArray =
  #"11111111111111111111111111111111111111111111111111111111"

pub const vault_script_hash: ByteArray =
  #"22222222222222222222222222222222222222222222222222222222"

pub const cycle_ms: Int = 600_000

pub const base_fee_ada: Int = 10_000_000

pub fn provider_addr() -> Address {
  Address {
    payment_credential: VerificationKey(provider_pkh),
    stake_credential: None,
  }
}

pub fn sub_addr(pkh: ByteArray) -> Address {
  Address {
    payment_credential: VerificationKey(pkh),
    stake_credential: None,
  }
}

pub fn vault_addr(sub_pkh: ByteArray) -> Address {
  Address {
    payment_credential: Script(vault_script_hash),
    stake_credential: Some(address.Inline(VerificationKey(sub_pkh))),
  }
}

pub fn oracle_addr() -> Address {
  Address {
    payment_credential: Script(vault_script_hash),
    stake_credential: None,
  }
}

pub fn default_params() -> VaultParams {
  VaultParams {
    provider: provider_addr(),
    cycle: cycle_ms,
    base_fee: base_fee_ada,
    oracle_nft: (oracle_policy, "SV_ORACLE"),
  }
}

pub fn make_ref(idx: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    output_index: idx,
  }
}

pub fn make_cip68(member_id: Int, paid_periods: Int, next_due: Int) -> Cip68<VaultState> {
  let name_data: Data = bytearray.concat("Member #", int_to_bytes(member_id))
  let tier_data: Data = tier_name(paid_periods)
  let periods_data: Data = paid_periods
  let img_data: Data = "ipfs://sv-card"
  Cip68 {
    metadata: [
      Pair("name", name_data),
      Pair("tier", tier_data),
      Pair("periods", periods_data),
      Pair("image", img_data),
    ],
    version: 1,
    extra: VaultState { member_id, paid_periods, next_due },
  }
}

pub fn oracle_value(lovelace: Int) -> Value {
  from_lovelace(lovelace) |> add(oracle_policy, "SV_ORACLE", 1)
}

pub fn vault_value(lovelace: Int, member_id: Int) -> Value {
  from_lovelace(lovelace)
    |> add(vault_script_hash, cip68_ref_name(member_id), 1)
}

pub fn user_nft_value(lovelace: Int, member_id: Int) -> Value {
  from_lovelace(lovelace)
    |> add(vault_script_hash, cip68_user_name(member_id), 1)
}

pub fn make_range(lower: Int, upper: Int) -> interval.Interval {
  interval.between(lower, upper)
}

pub fn make_oracle_input(ref: OutputReference, next_id: Int) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: oracle_addr(),
      value: oracle_value(2_000_000),
      datum: InlineDatum(OracleDatum { next_id }),
      reference_script: None,
    },
  }
}

pub fn make_oracle_output(next_id: Int) -> Output {
  Output {
    address: oracle_addr(),
    value: oracle_value(2_000_000),
    datum: InlineDatum(OracleDatum { next_id }),
    reference_script: None,
  }
}

pub fn make_vault_input(
  ref: OutputReference,
  sub_pkh: ByteArray,
  lovelace: Int,
  member_id: Int,
  paid_periods: Int,
  next_due: Int,
) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: vault_addr(sub_pkh),
      value: vault_value(lovelace, member_id),
      datum: InlineDatum(make_cip68(member_id, paid_periods, next_due)),
      reference_script: None,
    },
  }
}

pub fn make_vault_output(
  sub_pkh: ByteArray,
  lovelace: Int,
  member_id: Int,
  paid_periods: Int,
  next_due: Int,
) -> Output {
  Output {
    address: vault_addr(sub_pkh),
    value: vault_value(lovelace, member_id),
    datum: InlineDatum(make_cip68(member_id, paid_periods, next_due)),
    reference_script: None,
  }
}

pub fn make_provider_output(lovelace: Int) -> Output {
  Output {
    address: provider_addr(),
    value: from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

pub fn base_tx() -> Transaction {
  placeholder
}
