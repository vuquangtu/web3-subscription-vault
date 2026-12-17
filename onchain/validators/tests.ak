use cardano/address.{Script}
use cardano/assets.{add, from_lovelace, zero}
use cardano/certificate.{RegisterCredential}
use cardano/transaction.{Input, NoDatum, Output, Transaction}
use oracle_nft
use subscription_vault
use subscription_vault/test_helpers.{
  base_tx, cycle_ms, default_params, make_cip68, make_oracle_input,
  make_oracle_output, make_provider_output, make_range, make_ref,
  make_vault_input, make_vault_output, oracle_policy, provider_pkh, sub1_pkh,
  sub2_pkh, sub_addr, user_nft_value, vault_script_hash,
}
use subscription_vault/types.{
  BatchPair, Burn, Cancel, Charge, OracleConsume, Subscribe, TopUp,
  WithdrawRedeemer,
}
use subscription_vault/utils.{cip68_ref_name, cip68_user_name}

test happy_oracle_nft_mint() {
  let utxo_ref = make_ref(0)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [
        Input {
          output_reference: utxo_ref,
          output: Output {
            address: sub_addr(sub1_pkh),
            value: from_lovelace(5_000_000),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
      mint: zero |> add(oracle_policy, "SV_ORACLE", 1),
    }
  oracle_nft.oracle_nft.mint(utxo_ref, Void, oracle_policy, tx)
}

test happy_subscribe() {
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
        make_oracle_output(2),
        make_vault_output(sub1_pkh, 30_000_000, 1, 1, t_lower + cycle_ms),
        make_provider_output(10_000_000),
        Output {
          address: sub_addr(sub1_pkh),
          value: user_nft_value(2_000_000, 1),
          datum: NoDatum,
          reference_script: None,
        },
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

test happy_topup() {
  let params = default_params()
  let vault_ref = make_ref(1)
  let datum: Data = make_cip68(1, 1, 1_600_000)
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [make_vault_input(vault_ref, sub1_pkh, 12_000_000, 1, 1, 1_600_000)],
      outputs: [make_vault_output(sub1_pkh, 32_000_000, 1, 1, 1_600_000)],
    }
  subscription_vault.subscription_vault.spend(
    params,
    Some(datum),
    TopUp,
    vault_ref,
    tx,
  )
}

test happy_charge_single() {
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
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  let spend_ok =
    subscription_vault.subscription_vault.spend(
      params,
      None,
      Charge,
      vault_ref,
      tx,
    )
  let withdraw_ok =
    subscription_vault.subscription_vault.withdraw(
      params,
      WithdrawRedeemer { pairs: [BatchPair { input_index: 0, output_index: 0 }] },
      Script(vault_script_hash),
      tx,
    )
  spend_ok && withdraw_ok
}

test happy_batch_collect_3_vaults_mixed_tiers() {
  let params = default_params()
  let ref_a = make_ref(1)
  let ref_b = make_ref(2)
  let ref_d = make_ref(3)
  let t_lower = 3_000_000
  let t_upper = 3_150_000
  // A: period 2 -> 3 (Silver, 9 ADA)
  // B: period 5 -> 6 (Gold, 8 ADA)
  // D: period 1 -> 2 (Bronze, 10 ADA)
  // Total fee = 9 + 8 + 10 = 27 ADA
  let tx =
    Transaction {
      ..base_tx(),
      inputs: [
        make_vault_input(ref_a, sub1_pkh, 30_000_000, 1, 2, 2_900_000),
        make_vault_input(ref_b, sub1_pkh, 30_000_000, 2, 5, 2_950_000),
        make_vault_input(ref_d, sub2_pkh, 15_000_000, 4, 1, 2_980_000),
      ],
      outputs: [
        make_vault_output(sub1_pkh, 21_000_000, 1, 3, t_upper + cycle_ms),
        make_vault_output(sub1_pkh, 22_000_000, 2, 6, t_upper + cycle_ms),
        make_vault_output(sub2_pkh, 5_000_000, 4, 2, t_upper + cycle_ms),
        make_provider_output(27_000_000),
      ],
      withdrawals: [Pair(Script(vault_script_hash), 0)],
      extra_signatories: [provider_pkh],
      validity_range: make_range(t_lower, t_upper),
    }
  let s1 =
    subscription_vault.subscription_vault.spend(params, None, Charge, ref_a, tx)
  let s2 =
    subscription_vault.subscription_vault.spend(params, None, Charge, ref_b, tx)
  let s3 =
    subscription_vault.subscription_vault.spend(params, None, Charge, ref_d, tx)
  let w =
    subscription_vault.subscription_vault.withdraw(
      params,
      WithdrawRedeemer {
        pairs: [
          BatchPair { input_index: 0, output_index: 0 },
          BatchPair { input_index: 1, output_index: 1 },
          BatchPair { input_index: 2, output_index: 2 },
        ],
      },
      Script(vault_script_hash),
      tx,
    )
  s1 && s2 && s3 && w
}

test happy_cancel() {
  let params = default_params()
  let vault_ref = make_ref(1)
  let user_ref = make_ref(2)
  let datum: Data = make_cip68(1, 1, 1_600_000)
  let burned =
    zero
      |> add(vault_script_hash, cip68_ref_name(1), -1)
      |> add(vault_script_hash, cip68_user_name(1), -1)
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
          value: from_lovelace(21_800_000),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      mint: burned,
    }
  let spend_ok =
    subscription_vault.subscription_vault.spend(
      params,
      Some(datum),
      Cancel,
      vault_ref,
      tx,
    )
  let mint_ok =
    subscription_vault.subscription_vault.mint(
      params,
      Burn,
      vault_script_hash,
      tx,
    )
  spend_ok && mint_ok
}

test happy_publish_register_stake() {
  let params = default_params()
  let cert = RegisterCredential { credential: Script(vault_script_hash), deposit: Never }
  subscription_vault.subscription_vault.publish(params, Void, cert, base_tx())
}
