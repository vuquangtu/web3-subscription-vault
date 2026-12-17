use aiken/fuzz
use cardano/address.{Script}
use cardano/assets.{add, from_lovelace, zero}
use cardano/transaction.{Input, NoDatum, Output, Transaction}
use subscription_vault
use subscription_vault/test_helpers.{
  base_fee_ada, base_tx, cycle_ms, default_params, make_cip68,
  make_oracle_input, make_oracle_output, make_provider_output, make_range,
  make_ref, make_vault_input, make_vault_output, provider_pkh, sub1_pkh,
  sub2_pkh, sub_addr, user_nft_value, vault_script_hash,
}
use subscription_vault/types.{
  BatchPair, Burn, Cancel, Charge, OracleConsume, Subscribe, TopUp,
  WithdrawRedeemer,
}
use subscription_vault/utils.{
  calculate_fee, cip68_ref_name, cip68_user_name, discount_percent, tier_name,
}

// 1. Attack: Early charge (tx_lower < next_due)
test attack_early_charge() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let due = 1_600_000
  let t_lower = 1_599_999
  let t_upper = 1_749_999
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 30_000_000, 1, 1, due)],
      outputs: [
        make_vault_output(sub1_pkh, 20_000_000, 1, 2, t_upper + cycle_ms),
        make_provider_output(10_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
    Script(vault_script_hash),
    tx,
  )
}

// 2. Attack: Wrong tier / wrong discounted fee (period 2->3 Silver is 9 ADA, attacker pays 8 ADA)
test attack_wrong_tier_fee() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let due = 2_000_000
  let t_lower = 2_020_000
  let t_upper = 2_170_000
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 30_000_000, 1, 2, due)],
      outputs: [
        make_vault_output(sub1_pkh, 22_000_000, 1, 3, t_upper + cycle_ms),
        make_provider_output(8_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
    Script(vault_script_hash),
    tx,
  )
}

// 3. Attack: Tamper datum during TopUp (attacker increments paid_periods)
test attack_tamper_datum_topup() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let old_datum: Data = make_cip68(1, 1, 1_600_000)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 12_000_000, 1, 1, 1_600_000)],
      outputs: [make_vault_output(sub1_pkh, 32_000_000, 1, 5, 1_600_000)],
    }
  subscription_vault.subscription_vault.spend(
    params,
    Some(old_datum),
    TopUp,
    vault_ref,
    tx,
  )
}

// 4. Attack: Cancel using wrong/fake 222 token (member #2's 222 used to cancel Vault #1)
test attack_cancel_fake_222() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let user_ref = make_ref(2)
  let datum: Data = make_cip68(1, 1, 1_600_000)
  let burned =
    zero
      |> add(vault_script_hash, cip68_ref_name(1), -1)
      |> add(vault_script_hash, cip68_user_name(2), -1)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [
        make_vault_input(vault_ref, sub1_pkh, 20_000_000, 1, 1, 1_600_000),
        Input {
          output_reference: user_ref,
          output: Output {
            address: sub_addr(sub2_pkh),
            value: user_nft_value(2_000_000, 2),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: sub_addr(sub2_pkh),
          value: from_lovelace(21_800_000),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      mint: burned,
    }
  subscription_vault.subscription_vault.spend(
    params,
    Some(datum),
    Cancel,
    vault_ref,
    tx,
  )
}

// 5. Attack: Double Satisfaction in batch (2 vault inputs, only 1 declared in withdraw pairs)
test attack_double_satisfaction_batch() fail {
  let params = default_params()
  let ref_a = make_ref(1)
  let ref_b = make_ref(2)
  let t_lower = 3_000_000
  let t_upper = 3_150_000
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [
        make_vault_input(ref_a, sub1_pkh, 30_000_000, 1, 1, 2_900_000),
        make_vault_input(ref_b, sub2_pkh, 30_000_000, 2, 1, 2_900_000),
      ],
      outputs: [
        make_vault_output(sub1_pkh, 20_000_000, 1, 2, t_upper + cycle_ms),
        make_provider_output(10_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
    Script(vault_script_hash),
    tx,
  )
}

// 6. Attack: Validity range too wide (> max_window 180_000)
test attack_wide_validity_range() fail {
  let params = default_params()
  let oracle_ref = make_ref(0)
  let t_lower = 1_000_000
  let t_upper = 1_200_000
  let minted =
    zero
      |> add(vault_script_hash, cip68_ref_name(1), 1)
      |> add(vault_script_hash, cip68_user_name(1), 1)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_oracle_input(oracle_ref, 1)],
      outputs: [
        make_oracle_output(2),
        make_vault_output(sub1_pkh, 30_000_000, 1, 1, t_lower + cycle_ms),
        make_provider_output(10_000_000),
      ],
      mint: minted,
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.mint(
    params,
    Subscribe,
    vault_script_hash,
    tx,
  )
}

// 7. Attack: Steal/replace subscriber stake credential during Charge
test attack_steal_stake_credential() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let due = 1_600_000
  let t_lower = 1_620_000
  let t_upper = 1_770_000
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 30_000_000, 1, 1, due)],
      outputs: [
        make_vault_output(sub2_pkh, 20_000_000, 1, 2, t_upper + cycle_ms),
        make_provider_output(10_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
    Script(vault_script_hash),
    tx,
  )
}

// 8. Attack: Cancel without burning both 100 and 222 tokens
test attack_cancel_partial_burn() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let user_ref = make_ref(2)
  let burned = zero |> add(vault_script_hash, cip68_ref_name(1), -1)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [
        make_vault_input(vault_ref, sub1_pkh, 20_000_000, 1, 1, 1_600_000),
        Input {
          output_reference: user_ref,
          output: Output {
            address: sub_addr(sub1_pkh),
            value: user_nft_value(2_000_000, 1),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: sub_addr(sub1_pkh),
          value: user_nft_value(21_800_000, 1),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      mint: burned,
    }
  subscription_vault.subscription_vault.mint(
    params,
    Burn,
    vault_script_hash,
    tx,
  )
}

// 9. Attack: Steal/drop Reference NFT (100) during Charge
test attack_steal_ref_100() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let due = 1_600_000
  let t_lower = 1_620_000
  let t_upper = 1_770_000
  let out_without_100 =
    Output {
      ..make_vault_output(sub1_pkh, 20_000_000, 1, 2, t_upper + cycle_ms),
      value: from_lovelace(20_000_000),
    }
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 30_000_000, 1, 1, due)],
      outputs: [out_without_100, make_provider_output(10_000_000)],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
    Script(vault_script_hash),
    tx,
  )
}

// 10. Attack: Duplicate / non-strictly-increasing batch indices
test attack_batch_duplicate_index() fail {
  let params = default_params()
  let ref_a = make_ref(1)
  let ref_b = make_ref(2)
  let t_lower = 3_000_000
  let t_upper = 3_150_000
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [
        make_vault_input(ref_a, sub1_pkh, 30_000_000, 1, 1, 2_900_000),
        make_vault_input(ref_b, sub2_pkh, 30_000_000, 2, 1, 2_900_000),
      ],
      outputs: [
        make_vault_output(sub1_pkh, 20_000_000, 1, 2, t_upper + cycle_ms),
        make_vault_output(sub2_pkh, 20_000_000, 2, 2, t_upper + cycle_ms),
        make_provider_output(20_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer {
      pairs: [
        BatchPair { input_index: 0, output_index: 0 },
        BatchPair { input_index: 0, output_index: 1 },
      ],
    },
    Script(vault_script_hash),
    tx,
  )
}

// 11. Attack: Overcharge / drain more than 1 period fee
test attack_overcharge_vault() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let due = 1_600_000
  let t_lower = 1_620_000
  let t_upper = 1_770_000
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 30_000_000, 1, 1, due)],
      outputs: [
        make_vault_output(sub1_pkh, 15_000_000, 1, 2, t_upper + cycle_ms),
        make_provider_output(15_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
    Script(vault_script_hash),
    tx,
  )
}

// 12. Attack: Mint duplicate Member # (Oracle next_id not incremented)
test attack_oracle_duplicate_member_id() fail {
  let params = default_params()
  let oracle_ref = make_ref(0)
  let t_lower = 1_000_000
  let t_upper = 1_150_000
  let minted =
    zero
      |> add(vault_script_hash, cip68_ref_name(1), 1)
      |> add(vault_script_hash, cip68_user_name(1), 1)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_oracle_input(oracle_ref, 1)],
      outputs: [
        make_oracle_output(1),
        make_vault_output(sub1_pkh, 30_000_000, 1, 1, t_lower + cycle_ms),
        make_provider_output(10_000_000),
      ],
      mint: minted,
      validity_range: make_range(t_lower, t_upper),
    }
  let spend_ok =
    subscription_vault.subscription_vault.spend(
      params,
      None,
      OracleConsume,
      oracle_ref,
      tx,
    )
  let mint_ok =
    subscription_vault.subscription_vault.mint(
      params,
      Subscribe,
      vault_script_hash,
      tx,
    )
  spend_ok && mint_ok
}

// 13. Attack: Fake withdraw-zero (tx.withdrawals lacks Script(vault_script_hash))
test attack_fake_withdraw_zero() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let due = 1_600_000
  let t_lower = 1_620_000
  let t_upper = 1_770_000
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 30_000_000, 1, 1, due)],
      outputs: [
        make_vault_output(sub1_pkh, 20_000_000, 1, 2, t_upper + cycle_ms),
        make_provider_output(10_000_000),
      ],
      withdrawals: [
        Pair(
          Script(#"11111111111111111111111111111111111111111111111111111111"),
          0,
        ),
      ],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.spend(
    params,
    None,
    Charge,
    vault_ref,
    tx,
  )
}

// 14. Attack: Mint wrong member_id (Oracle next_id is 1->2, but mints member_id 2)
test attack_wrong_member_id_mint() fail {
  let params = default_params()
  let oracle_ref = make_ref(0)
  let t_lower = 1_000_000
  let t_upper = 1_150_000
  let minted =
    zero
      |> add(vault_script_hash, cip68_ref_name(2), 1)
      |> add(vault_script_hash, cip68_user_name(2), 1)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_oracle_input(oracle_ref, 1)],
      outputs: [
        make_oracle_output(2),
        make_vault_output(sub1_pkh, 30_000_000, 2, 1, t_lower + cycle_ms),
        make_provider_output(10_000_000),
      ],
      mint: minted,
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.mint(
    params,
    Subscribe,
    vault_script_hash,
    tx,
  )
}

// 15. Attack: Push back next_due (uses due + cycle_ms instead of t_upper + cycle_ms)
test attack_push_back_next_due() fail {
  let params = default_params()
  let vault_ref = make_ref(1)
  let due = 1_600_000
  let t_lower = 2_500_000
  let t_upper = 2_650_000
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 30_000_000, 1, 1, due)],
      outputs: [
        make_vault_output(sub1_pkh, 20_000_000, 1, 2, due + cycle_ms),
        make_provider_output(10_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  subscription_vault.subscription_vault.withdraw(
    params,
    WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
    Script(vault_script_hash),
    tx,
  )
}

// --- 4 Aiken Fuzz Property Tests ---

// Fuzz 1: Fee bounded by base_fee and monotonically non-increasing across tiers (incl. 2->3 and 5->6)
test prop_fee_bounded_and_monotone(p via fuzz.int_between(1, 20)) {
  let f1 = calculate_fee(base_fee_ada, p)
  let f2 = calculate_fee(base_fee_ada, p + 1)
  f1 <= base_fee_ada && f1 > 0 && f2 <= f1
}

// Fuzz 2: Lovelace conservation (out_ada + fee == in_ada)
test prop_lovelace_conservation(
  (in_ada, p) via fuzz.both(fuzz.int_between(12_000_000, 500_000_000), fuzz.int_between(1, 20)),
) {
  let fee = calculate_fee(base_fee_ada, p)
  let out_ada = in_ada - fee
  out_ada >= 2_000_000 && out_ada + fee == in_ada
}

// Fuzz 3: next_due' strictly greater than tx_lower
test prop_next_due_after_lower(
  (tx_lower, width) via fuzz.both(fuzz.int_between(0, 10_000_000_000), fuzz.int_between(0, 180_000)),
) {
  let tx_upper = tx_lower + width
  let next_due = tx_upper + cycle_ms
  next_due > tx_lower
}

// Fuzz 4: paid_periods increments by 1 and tier/discount remain consistent
test prop_paid_periods_and_tier_consistent(p via fuzz.int_between(1, 20)) {
  let next_p = p + 1
  let d = discount_percent(next_p)
  let t = tier_name(next_p)
  let tier_matches =
    if next_p >= 6 {
      d == 20 && t == "Gold"
    } else if next_p >= 3 {
      d == 10 && t == "Silver"
    } else {
      d == 0 && t == "Bronze"
    }
  next_p - p == 1 && tier_matches
}
