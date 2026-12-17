use aiken/collection/dict
use aiken/collection/list
use cardano/assets.{AssetName, PolicyId, tokens}
use cardano/transaction.{OutputReference, Transaction}

pub const oracle_token_name: AssetName = "SV_ORACLE"

validator oracle_nft(utxo_ref: OutputReference) {
  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    let has_utxo =
      list.any(tx.inputs, fn(input) { input.output_reference == utxo_ref })
    expect [Pair(name, qty)] = dict.to_pairs(tokens(tx.mint, policy_id))
    has_utxo && name == oracle_token_name && qty == 1
  }

  else(_) {
    fail
  }
}
