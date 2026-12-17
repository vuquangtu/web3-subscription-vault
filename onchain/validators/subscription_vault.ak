use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/primitive/bytearray
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{PolicyId, lovelace_of, quantity_of, tokens, without_lovelace}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use subscription_vault/types.{
  BatchPair, Burn, Cancel, Charge, Cip68, MintRedeemer, OracleConsume,
  OracleDatum, SpendRedeemer, Subscribe, TopUp, VaultParams, VaultState,
  WithdrawRedeemer,
}
use subscription_vault/utils.{
  calculate_fee, cip68_ref_name, cip68_user_name, get_finite_bounds, has_nft,
  list_at, min_vault_lovelace, sum_lovelace_to, valid_cip68_metadata,
}

validator subscription_vault(params: VaultParams) {
  spend(
    datum: Option<Data>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(own_input) =
      list.find(tx.inputs, fn(i) { i.output_reference == own_ref })
    let own_addr = own_input.output.address
    expect Script(own_hash) = own_addr.payment_credential
    let is_oracle = has_nft(own_input.output.value, params.oracle_nft)

    when redeemer is {
      OracleConsume -> {
        let minted = dict.to_pairs(tokens(tx.mint, own_hash))
        is_oracle && !list.is_empty(minted)
      }

      Charge ->
        !is_oracle && pairs.has_key(tx.withdrawals, Script(own_hash))

      TopUp -> {
        expect !is_oracle
        expect Some(raw_datum) = datum
        expect old_cip68: Cip68<VaultState> = raw_datum
        let ref_name = cip68_ref_name(old_cip68.extra.member_id)
        expect quantity_of(own_input.output.value, own_hash, ref_name) == 1
        expect [cont_out] =
          list.filter(
            tx.outputs,
            fn(out) { quantity_of(out.value, own_hash, ref_name) == 1 },
          )
        let same_addr = cont_out.address == own_addr
        let same_datum = cont_out.datum == InlineDatum(old_cip68)
        let same_tokens =
          without_lovelace(cont_out.value) == without_lovelace(
            own_input.output.value,
          )
        let more_ada =
          lovelace_of(cont_out.value) > lovelace_of(own_input.output.value)
        same_addr && same_datum && same_tokens && more_ada
      }

      Cancel -> {
        expect !is_oracle
        expect Some(raw_datum) = datum
        expect old_cip68: Cip68<VaultState> = raw_datum
        let ref_name = cip68_ref_name(old_cip68.extra.member_id)
        let user_name = cip68_user_name(old_cip68.extra.member_id)
        quantity_of(tx.mint, own_hash, ref_name) == -1 && quantity_of(
          tx.mint,
          own_hash,
          user_name,
        ) == -1
      }
    }
  }

  mint(redeemer: MintRedeemer, policy_id: PolicyId, tx: Transaction) {
    let minted_pairs = dict.to_pairs(tokens(tx.mint, policy_id))

    when redeemer is {
      Subscribe -> {
        let (tx_lower, _tx_upper) = get_finite_bounds(tx.validity_range)
        expect [oracle_in] =
          list.filter(
            tx.inputs,
            fn(i) { has_nft(i.output.value, params.oracle_nft) },
          )
        expect InlineDatum(raw_oracle) = oracle_in.output.datum
        expect OracleDatum { next_id } = raw_oracle
        expect next_id >= 1

        expect [oracle_out] =
          list.filter(
            tx.outputs,
            fn(o) { has_nft(o.value, params.oracle_nft) },
          )
        let oracle_addr_ok = oracle_out.address == oracle_in.output.address
        let oracle_ada_ok =
          lovelace_of(oracle_out.value) >= lovelace_of(oracle_in.output.value)
        let oracle_datum_ok =
          oracle_out.datum == InlineDatum(OracleDatum { next_id: next_id + 1 })

        let ref_name = cip68_ref_name(next_id)
        let user_name = cip68_user_name(next_id)
        let mint_ok =
          list.length(minted_pairs) == 2 && quantity_of(
            tx.mint,
            policy_id,
            ref_name,
          ) == 1 && quantity_of(tx.mint, policy_id, user_name) == 1

        expect [vault_out] =
          list.filter(
            tx.outputs,
            fn(o) { quantity_of(o.value, policy_id, ref_name) == 1 },
          )
        let vault_addr_ok =
          vault_out.address.payment_credential == Script(policy_id)
        let vault_ada_ok = lovelace_of(vault_out.value) >= min_vault_lovelace
        expect InlineDatum(raw_vault) = vault_out.datum
        expect vault_cip68: Cip68<VaultState> = raw_vault
        let vault_state_ok =
          vault_cip68.extra.member_id == next_id && vault_cip68.extra.paid_periods == 1 && vault_cip68.extra.next_due == tx_lower + params.cycle
        let vault_meta_ok = valid_cip68_metadata(vault_cip68, next_id, 1)

        let fee_ok =
          sum_lovelace_to(tx.outputs, params.provider) >= params.base_fee

        oracle_addr_ok && oracle_ada_ok && oracle_datum_ok && mint_ok && vault_addr_ok && vault_ada_ok && vault_state_ok && vault_meta_ok && fee_ok
      }

      Burn -> {
        expect !list.is_empty(minted_pairs)
        list.all(
          minted_pairs,
          fn(p) {
            let Pair(name, qty) = p
            let suffix = bytearray.drop(name, 4)
            let is_ref = bytearray.take(name, 4) == #"000643b0"
            let counter_prefix =
              if is_ref {
                #"000de140"
              } else {
                #"000643b0"
              }
            let counter_name = bytearray.concat(counter_prefix, suffix)
            qty == -1 && quantity_of(tx.mint, policy_id, counter_name) == -1 && list.any(
              tx.inputs,
              fn(i) { quantity_of(i.output.value, policy_id, name) == 1 },
            )
          },
        )
      }
    }
  }

  withdraw(redeemer: WithdrawRedeemer, account: Credential, tx: Transaction) {
    expect Script(own_hash) = account
    expect VerificationKey(provider_pkh) = params.provider.payment_credential
    expect list.has(tx.extra_signatories, provider_pkh)
    expect dict.is_empty(tokens(tx.mint, own_hash))

    let (tx_lower, tx_upper) = get_finite_bounds(tx.validity_range)
    expect !list.is_empty(redeemer.pairs)

    let vault_input_count =
      list.foldl(
        tx.inputs,
        0,
        fn(i, acc) {
          if i.output.address.payment_credential == Script(own_hash) && !has_nft(
            i.output.value,
            params.oracle_nft,
          ) {
            acc + 1
          } else {
            acc
          }
        },
      )
    expect vault_input_count == list.length(redeemer.pairs)

    let (_, _, total_fee) =
      list.foldl(
        redeemer.pairs,
        (-1, -1, 0),
        fn(pair, acc) {
          let (prev_in, prev_out, fee_acc) = acc
          let BatchPair { input_index, output_index } = pair
          expect input_index > prev_in
          expect output_index > prev_out

          let in_utxo: Input = list_at(tx.inputs, input_index)
          let out_utxo: Output = list_at(tx.outputs, output_index)

          expect in_utxo.output.address.payment_credential == Script(own_hash)
          expect !has_nft(in_utxo.output.value, params.oracle_nft)
          expect out_utxo.address == in_utxo.output.address

          expect InlineDatum(raw_old) = in_utxo.output.datum
          expect old_cip68: Cip68<VaultState> = raw_old
          let ref_name = cip68_ref_name(old_cip68.extra.member_id)
          expect quantity_of(in_utxo.output.value, own_hash, ref_name) == 1
          expect
            without_lovelace(out_utxo.value) == without_lovelace(
              in_utxo.output.value,
            )

          expect tx_lower >= old_cip68.extra.next_due
          let new_periods = old_cip68.extra.paid_periods + 1
          let fee = calculate_fee(params.base_fee, new_periods)
          let new_due = tx_upper + params.cycle

          expect InlineDatum(raw_new) = out_utxo.datum
          expect new_cip68: Cip68<VaultState> = raw_new
          expect new_cip68.extra.member_id == old_cip68.extra.member_id
          expect new_cip68.extra.paid_periods == new_periods
          expect new_cip68.extra.next_due == new_due
          expect
            valid_cip68_metadata(
              new_cip68,
              old_cip68.extra.member_id,
              new_periods,
            )

          let in_ada = lovelace_of(in_utxo.output.value)
          let out_ada = lovelace_of(out_utxo.value)
          expect out_ada >= min_vault_lovelace
          expect out_ada == in_ada - fee

          (input_index, output_index, fee_acc + fee)
        },
      )

    sum_lovelace_to(tx.outputs, params.provider) >= total_fee
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    when certificate is {
      RegisterCredential { credential, .. } ->
        when credential is {
          Script(_) -> True
          _ -> False
        }
      _ -> False
    }
  }

  else(_) {
    fail
  }
}
