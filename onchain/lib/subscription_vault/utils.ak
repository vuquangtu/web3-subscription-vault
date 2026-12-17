use aiken/collection/list
use aiken/collection/pairs
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use aiken/primitive/string
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId, Value, lovelace_of, quantity_of}
use cardano/transaction.{Output, ValidityRange}
use subscription_vault/types.{Cip68, VaultState}

pub const max_window: Int = 180_000

pub const min_vault_lovelace: Int = 2_000_000

pub const cip68_ref_prefix: ByteArray = #"000643b0"

pub const cip68_user_prefix: ByteArray = #"000de140"

pub fn discount_percent(paid_periods: Int) -> Int {
  if paid_periods >= 6 {
    20
  } else if paid_periods >= 3 {
    10
  } else {
    0
  }
}

pub fn tier_name(paid_periods: Int) -> ByteArray {
  if paid_periods >= 6 {
    "Gold"
  } else if paid_periods >= 3 {
    "Silver"
  } else {
    "Bronze"
  }
}

pub fn calculate_fee(base_fee: Int, paid_periods: Int) -> Int {
  base_fee * (100 - discount_percent(paid_periods)) / 100
}

pub fn int_to_bytes(n: Int) -> ByteArray {
  string.to_bytearray(string.from_int(n))
}

pub fn cip68_ref_name(member_id: Int) -> AssetName {
  bytearray.concat(cip68_ref_prefix, int_to_bytes(member_id))
}

pub fn cip68_user_name(member_id: Int) -> AssetName {
  bytearray.concat(cip68_user_prefix, int_to_bytes(member_id))
}

pub fn get_finite_bounds(range: ValidityRange) -> (Int, Int) {
  expect Finite(lower) = range.lower_bound.bound_type
  expect Finite(upper) = range.upper_bound.bound_type
  expect upper >= lower
  expect upper - lower <= max_window
  (lower, upper)
}

pub fn has_nft(val: Value, nft: (PolicyId, AssetName)) -> Bool {
  quantity_of(val, nft.1st, nft.2nd) == 1
}

pub fn sum_lovelace_to(outputs: List<Output>, target: Address) -> Int {
  list.foldl(
    outputs,
    0,
    fn(out, acc) {
      if out.address == target {
        acc + lovelace_of(out.value)
      } else {
        acc
      }
    },
  )
}

pub fn valid_cip68_metadata(
  cip68: Cip68<VaultState>,
  expected_member_id: Int,
  expected_periods: Int,
) -> Bool {
  let expected_name: Data =
    bytearray.concat("Member #", int_to_bytes(expected_member_id))
  let expected_tier: Data = tier_name(expected_periods)
  let expected_periods_data: Data = expected_periods
  expect Some(name_data) = pairs.get_first(cip68.metadata, "name")
  expect Some(tier_data) = pairs.get_first(cip68.metadata, "tier")
  expect Some(periods_data) = pairs.get_first(cip68.metadata, "periods")
  cip68.version == 1 && name_data == expected_name && tier_data == expected_tier && periods_data == expected_periods_data
}

pub fn list_at(items: List<a>, idx: Int) -> a {
  expect Some(item) = list.at(items, idx)
  item
}
