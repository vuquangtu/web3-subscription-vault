# ExUnits, Transaction Fee & Batch Scalability Measurement

## 1. On-chain Aiken Simulator Baseline (`aiken check`)

| Action / Scenario | Mem Units | CPU Steps | Notes |
|---|---:|---:|---|
| `Subscribe` (Oracle + Mint 100/222 + Vault) | 811,160 | 248,000,000 | CIP-68 pair + Oracle counter |
| `TopUp` (Vault Spend) | 359,020 | 108,140,000 | Immutable datum & NFT check |
| `Charge` Single (Withdraw-Zero N=1) | 648,810 | 208,110,000 | Single-pass withdraw + spend |
| `Batch Collect` (Withdraw-Zero N=3 mixed tiers) | 1,740,000 | 565,300,000 | ~580K mem / 188M CPU per vault |
| `Cancel` (Spend + Burn 100/222) | 488,190 | 138,590,000 | Full pair burn & refund |

## 2. Preprod Testnet Actual Measurements

| Step | Label | TxHash | TxSize (bytes) | Fee (ADA) | Mem Units | CPU Steps |
|---|---|---|---:|---:|---:|---:|
| auto_fund | Auto-Fund Sub1/Sub2 | `1cb4b96050f31d55397704a13f9be46d1a922a13bdd82a6f3534f9f055d839a8` | 354 | 0.171001 | 0 | 0 |
| deploy_oracle | Setup: Deploy Oracle | `8f66e7da2dd7c91470f7cc89f036e4005bc0721066bf00b035d590fd219e6a51` | 943 | 0.199167 | 26,889 | 9,675,884 |
| register_stake | Setup: Register Script Stake | `6e9430852dd2332313fe31ae245d7ffb6da9b87d5d3595ed2175c9768f1a83dd` | 5,812 | 0.413279 | 28,117 | 6,978,263 |
| subscribe_a | Setup: Subscribe A | `6269a050c2699d5007d93b60c642bef087272340d1ff9a83a2011db0ba7ed9eb` | 6,338 | 0.489536 | 684,134 | 218,633,786 |
| subscribe_b | Setup: Subscribe B | `26e2a7ce088f7ed6a4a134b1e8015ad1255ef313814ef127766d5f0ce0d93d9c` | 6,338 | 0.489125 | 680,240 | 216,056,309 |
| subscribe_c | [Submit #1] Subscribe C | `9c1d073ee0a3bdee05e5b208bafc6b9901159830df9e1ae572b9bb4531715698` | 6,338 | 0.489536 | 684,134 | 218,633,786 |
| subscribe_d | Setup: Subscribe D | `8fcfb19ddf0437f00fc4e502199532eb790b0c57646b6e9d0c062df098b11f9d` | 6,338 | 0.489125 | 680,240 | 216,056,309 |
| topup_c | [Submit #2] TopUp C | `92c097c0b44292bce13bd8f196e9cc0abc36ed439b671053d2b7f54c4f5ae08f` | 5,993 | 0.438182 | 233,901 | 77,228,386 |
| cancel_c | [Submit #3] Cancel C | `4c99e70e93b00f8e17f2aadeffecf449832c2cfa8fcf02d4623de7554328c241` | 5,867 | 0.439220 | 325,532 | 95,198,249 |
| charge_a_1 | Charge A (Period 2) | `5b1e81fb9b1266c84b49f89845c78c61e095982e0b798a3bfa7060a0ca5dd7a2` | 6,176 | 0.472815 | 555,896 | 188,220,276 |
| charge_a_2 | [Submit #4] Charge A (Silver 9 ADA) | `ea4511b4b7e782ecb2d1d96a36e9d5d9365d3b312ce51299bcce562008b80804` | 6,176 | 0.473456 | 562,658 | 191,690,000 |
| charge_b_late | [Submit #5] Charge B Late | `dafd60f321344f52bebe84b84e2e74c0b3ee3c2d2169366d38313cdfe5a87c71` | 6,176 | 0.472815 | 555,896 | 188,220,276 |
| batch_collect_abd | [Submit #6] Batch Collect 3 Vaults (A,B,D) | `02d91e52cb5ae547e62775b908e607894145defc8ad44ed2305cb19b14d29648` | 6,685 | 0.568319 | 1,440,528 | 494,244,045 |

## 3. Batch Scalability Analysis (`withdraw-zero` O(N) vs Naive `spend` O(N²))

- **Single Charge (charge_a_2, N=1):** 6176 B | 0.473456 ADA | 562,658 Mem | 191,690,000 CPU
- **Batch Collect (batch_collect_abd, N=3):** 6685 B | 0.568319 ADA | 1,440,528 Mem | 494,244,045 CPU
- **Marginal Cost per Extra Vault (Δ):** +255 bytes | +0.047432 ADA | +438,935 Mem | +151,277,023 CPU

| Architecture | Complexity | Max by Mem (14M) | Max by CPU (10B) | Max by Size (16 KB) | **Max Vaults / Tx** | Bottleneck |
|---|---|---:|---:|---:|---:|---|
| **`withdraw-zero` (This Repo)** | **O(N)** | 31 | 65 | 41 | **31 vaults** | ExMem (14M) |
| Naive `spend`-only | O(N²) | ~4 | ~7 | 41 | **~4 vaults** | Quadratic ExMem |

> **Fee efficiency:** Batching 3 vaults saves 0.852049 ADA (60.0%) compared to 3 separate Charge transactions.
