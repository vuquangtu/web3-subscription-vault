# Web3 Subscription Vault (Cardano Preprod · Plutus V3 · CIP-68)

Giao thức thu phí thuê bao định kỳ (**Pull-Payment**) kết hợp thẻ hội viên động chuẩn **CIP-68 (`100` / `222`)** và cơ chế **Withdraw-Zero Batch Collect** trên Cardano Preprod Testnet.

## Toolchain Thực Tế

| Thành phần | Phiên bản |
|---|---|
| Aiken | `v1.1.23+8949565` (Plutus V3) |
| Aiken Stdlib / Vodka / Fuzz | `aiken-lang/stdlib v3.1.0`, `sidan-lab/vodka 0.1.23`, `aiken-lang/fuzz v2.2.0` |
| Node.js / npm | `v22.14.0` / `10.9.2` |
| Off-chain SDK | `@meshsdk/core ^1.9.1`, `tsx`, `vitest` |
| Web Frontend | `Next.js 14.2.x` (App Router) + `React 18.3.x` |
| Network | Cardano Preprod Testnet (`Demeter Blockfrost Port` mặc định, `Blockfrost` fallback) |

## Thông Số Giao Thức

- `provider`: Địa chỉ nhận phí của Nhà cung cấp
- `cycle`: `600_000` ms (10 phút)
- `base_fee`: `10_000_000` Lovelace (10 ADA)
- `max_window` (hằng số nội bộ): `180_000` ms (3 phút)
- **Hạng thẻ & Giảm giá (theo `paid_periods` mới):**
  - **Bronze** (Kỳ 1–2): `0%` → **10 ADA**
  - **Silver** (Kỳ 3–5): `10%` → **9 ADA**
  - **Gold** (Kỳ ≥ 6): `20%` → **8 ADA**

## Kiến Trúc & Sơ Đồ eUTxO

```mermaid
flowchart LR
  O["Oracle UTxO (SV_ORACLE NFT, next_id)"] -->|Subscribe: Spend + Update next_id+1| O2["Oracle UTxO (next_id + 1)"]
  Sub["Subscriber Wallet"] -->|Subscribe: Pay 10 ADA + Mint 100/222| V1["Vault UTxO (CIP-68 100 + ADA)"]
  Sub -->|Receives| U222["User Wallet (CIP-68 222 NFT)"]
  Sub -->|TopUp: Spend + Keep Datum/NFT| V2["Vault UTxO (+ADA)"]
  V1 -->|"Charge / Batch Collect · Withdraw-Zero O(N)"| V3["Vault UTxO (periods+1, next_due')"]
  V1 -->|Withdraw-Zero| Prov["Provider Wallet (Total Fee)"]
  V1 -->|"Cancel + Burn 100 & 222"| Sub
```

### 4 Handler của Multi-Purpose Validator (`subscription_vault`)
1. `spend`: Xử lý `OracleConsume`, `TopUp`, `Cancel`, và ủy quyền `Charge` qua `withdrawals` (Withdraw-Zero).
2. `mint`: Xử lý `Subscribe` (đúc cặp `100`+`222`, tăng Oracle `next_id`) và `Burn` (đốt đủ cặp khi `Cancel`).
3. `withdraw`: Khối kiểm tra trung tâm chạy 1 lần O(N) cho `Charge` / `Batch Collect`, bắt buộc danh sách `(input_index, output_index)` tăng ngặt cả hai chiều và khớp 100% số Vault input.
4. `publish`: Cho phép đăng ký stake credential của script (`RegisterCredential`).

## Bộ Kiểm Thử An Toàn On-Chain (`aiken check`)

| # | Attack / Property Test | Mục tiêu bảo vệ | Kết quả |
|---|---|---|---|
| 1 | `attack_early_charge` | Chặn thu phí trước `next_due` | PASS |
| 2 | `attack_wrong_tier_fee` | Chặn thu sai mức giá/hạng ưu đãi | PASS |
| 3 | `attack_tamper_datum_topup` | Chặn sửa `paid_periods`/`next_due` khi `TopUp` | PASS |
| 4 | `attack_cancel_fake_222` | Chặn hủy gói bằng thẻ `222` của member khác | PASS |
| 5 | `attack_double_satisfaction_batch` | Chặn bỏ sót Vault input ngoài danh sách `pairs` | PASS |
| 6 | `attack_wide_validity_range` | Chặn validity range > `180_000` ms | PASS |
| 7 | `attack_steal_stake_credential` | Chặn tráo stake credential của Subscriber | PASS |
| 8 | `attack_cancel_partial_burn` | Chặn `Cancel` chỉ đốt `100` mà giữ lại `222` | PASS |
| 9 | `attack_steal_ref_100` | Chặn lấy mất thẻ `100` khỏi continuing output | PASS |
| 10 | `attack_batch_duplicate_index` | Chặn lặp/không tăng ngặt index trong batch | PASS |
| 11 | `attack_overcharge_vault` | Chặn rút vượt mức phí 1 chu kỳ | PASS |
| 12 | `attack_oracle_duplicate_member_id` | Chặn không tăng `next_id` của Oracle | PASS |
| 13 | `attack_fake_withdraw_zero` | Chặn `Charge` giả mạo thiếu `Script(vault_script_hash)` trong `withdrawals` | PASS |
| 14 | `attack_wrong_member_id_mint` | Chặn đúc sai `member_id` lệch với Oracle `next_id` | PASS |
| 15 | `attack_push_back_next_due` | Chặn đẩy lùi `next_due` (`due + cycle`) khi thu phí trễ | PASS |
| F1–F4 | `prop_fee_bounded_and_monotone`, `prop_lovelace_conservation`, `prop_next_due_after_lower`, `prop_paid_periods_and_tier_consistent` | 4 bất biến Fuzz (100 mẫu mỗi test) | PASS |

## Đo Lường ExUnits & Phí Giao Dịch (Đơn lẻ vs Batch)

<!-- EXUNITS:START -->
### So Sánh Đo Lường Thực Tế Trên Preprod (Đơn lẻ `N=1` vs Batch `N=3`)

| Giao dịch | TxSize (bytes) | Fee (ADA) | Mem Units | CPU Steps | Ghi chú |
|---|---:|---:|---:|---:|---|
| `Charge` đơn lẻ (`charge_a_2`, `N=1`) | 6,176 | 0.473456 | 562,658 | 191,690,000 | Withdraw-Zero 1 Vault (Silver 9 ADA) |
| `Batch Collect` (`batch_collect_abd`, `N=3`) | 6,685 | 0.568319 | 1,440,528 | 494,244,045 | Withdraw-Zero 3 Vaults (A, B, D — 28 ADA) |
| **Chi phí biên / Vault tăng thêm ($\Delta$)** | **+255** | **+0.047432** | **+438,935** | **+151,277,023** | Tuyến tính $O(N)$, tiết kiệm **60.0%** phí Tx |

### Ước Lượng Khả Năng Mở Rộng Batch (Giới Hạn Preprod)

Đối chiếu tham số giao thức Cardano Preprod (`max_tx_ex_mem = 14,000,000`, `max_tx_ex_steps = 10,000,000,000`, `max_tx_size = 16,384` bytes):

| Kiến trúc | Độ phức tạp | Giới hạn Mem (14M) | Giới hạn CPU (10B) | Giới hạn Size (16 KB) | **Số Vault tối đa / 1 Tx** | Điểm nghẽn |
|---|---|---:|---:|---:|---:|---|
| **`withdraw-zero` (Repo này)** | **$O(N)$** | 31 | 65 | 41 | **31 vaults** | ExMem (14M) |
| `spend` thuần (không withdraw-zero) | $O(N^2)$ | ~4 | ~7 | 41 | **~4 vaults** | ExMem tăng bậc hai |

Xem chi tiết toàn bộ 13 giao dịch Preprod tại [docs/measure.md](docs/measure.md).
<!-- EXUNITS:END -->

## Nhật Ký Giao Dịch Preprod (TxHash)

<!-- TXLOG:START -->
### Setup Tx (Khởi tạo & Chuẩn bị kịch bản)

| Bước | Mô tả | TxHash (Preprod Cardanoscan) |
|---|---|---|
| `auto_fund` | Cấp vốn Sub 1 & Sub 2 từ Provider | [`1cb4b96050f31d55397704a13f9be46d1a922a13bdd82a6f3534f9f055d839a8`](https://preprod.cardanoscan.io/transaction/1cb4b96050f31d55397704a13f9be46d1a922a13bdd82a6f3534f9f055d839a8) |
| `deploy_oracle` | Khởi tạo Oracle NFT (`SV_ORACLE`, `next_id = 1`) | [`8f66e7da2dd7c91470f7cc89f036e4005bc0721066bf00b035d590fd219e6a51`](https://preprod.cardanoscan.io/transaction/8f66e7da2dd7c91470f7cc89f036e4005bc0721066bf00b035d590fd219e6a51) |
| `register_stake` | Đăng ký Stake Credential cho Script (`publish`) | [`6e9430852dd2332313fe31ae245d7ffb6da9b87d5d3595ed2175c9768f1a83dd`](https://preprod.cardanoscan.io/transaction/6e9430852dd2332313fe31ae245d7ffb6da9b87d5d3595ed2175c9768f1a83dd) |
| `subscribe_a` | Đăng ký Vault A (`Member #1`, 35 ADA) | [`6269a050c2699d5007d93b60c642bef087272340d1ff9a83a2011db0ba7ed9eb`](https://preprod.cardanoscan.io/transaction/6269a050c2699d5007d93b60c642bef087272340d1ff9a83a2011db0ba7ed9eb) |
| `subscribe_b` | Đăng ký Vault B (`Member #2`, 25 ADA) | [`26e2a7ce088f7ed6a4a134b1e8015ad1255ef313814ef127766d5f0ce0d93d9c`](https://preprod.cardanoscan.io/transaction/26e2a7ce088f7ed6a4a134b1e8015ad1255ef313814ef127766d5f0ce0d93d9c) |
| `subscribe_d` | Đăng ký Vault D (`Member #4`, 15 ADA) | [`8fcfb19ddf0437f00fc4e502199532eb790b0c57646b6e9d0c062df098b11f9d`](https://preprod.cardanoscan.io/transaction/8fcfb19ddf0437f00fc4e502199532eb790b0c57646b6e9d0c062df098b11f9d) |
| `charge_a_1` | Thu phí kỳ 2 Vault A (Bronze 10 ADA) | [`5b1e81fb9b1266c84b49f89845c78c61e095982e0b798a3bfa7060a0ca5dd7a2`](https://preprod.cardanoscan.io/transaction/5b1e81fb9b1266c84b49f89845c78c61e095982e0b798a3bfa7060a0ca5dd7a2) |

### 6 Giao Dịch Nộp Bài (Chính Thức)

| # | Kịch bản | Chi tiết xác minh on-chain | TxHash (Preprod Cardanoscan) |
|---:|---|---|---|
| **1** | **Subscribe** (`subscribe_c`) | Mint cặp CIP-68 `100`+`222` (`Member #3`), tăng Oracle `next_id`, thu 10 ADA kỳ 1 | [`9c1d073ee0a3bdee05e5b208bafc6b9901159830df9e1ae572b9bb4531715698`](https://preprod.cardanoscan.io/transaction/9c1d073ee0a3bdee05e5b208bafc6b9901159830df9e1ae572b9bb4531715698) |
| **2** | **TopUp** (`topup_c`) | Nạp thêm +10 ADA vào Vault C, giữ nguyên datum & thẻ `100` | [`92c097c0b44292bce13bd8f196e9cc0abc36ed439b671053d2b7f54c4f5ae08f`](https://preprod.cardanoscan.io/transaction/92c097c0b44292bce13bd8f196e9cc0abc36ed439b671053d2b7f54c4f5ae08f) |
| **3** | **Cancel** (`cancel_c`) | Chủ sở hữu thẻ `222` hủy gói C, đốt cả `100` & `222`, hoàn toàn bộ số dư | [`4c99e70e93b00f8e17f2aadeffecf449832c2cfa8fcf02d4623de7554328c241`](https://preprod.cardanoscan.io/transaction/4c99e70e93b00f8e17f2aadeffecf449832c2cfa8fcf02d4623de7554328c241) |
| **4** | **Charge đúng hạn — Thăng hạng Silver** (`charge_a_2`) | Thu kỳ 3 Vault A, **thăng hạng Silver (giảm 10% còn 9 ADA)** | [`ea4511b4b7e782ecb2d1d96a36e9d5d9365d3b312ce51299bcce562008b80804`](https://preprod.cardanoscan.io/transaction/ea4511b4b7e782ecb2d1d96a36e9d5d9365d3b312ce51299bcce562008b80804) |
| **5** | **Charge quá hạn ≥ 1 chu kỳ** (`charge_b_late`) | Vault B trễ > 10 phút, chỉ thu đúng 1 kỳ Bronze (10 ADA), trượt hạn +10 phút | [`dafd60f321344f52bebe84b84e2e74c0b3ee3c2d2169366d38313cdfe5a87c71`](https://preprod.cardanoscan.io/transaction/dafd60f321344f52bebe84b84e2e74c0b3ee3c2d2169366d38313cdfe5a87c71) |
| **6** | **Batch Collect 3 gói nhiều hạng thẻ** (`batch_collect_abd`) | Gộp **đúng 3 Vault (A: Silver 9 ADA, B: Silver 9 ADA, D: Bronze 10 ADA)** qua `withdraw-zero` = 28 ADA | [`02d91e52cb5ae547e62775b908e607894145defc8ad44ed2305cb19b14d29648`](https://preprod.cardanoscan.io/transaction/02d91e52cb5ae547e62775b908e607894145defc8ad44ed2305cb19b14d29648) |
<!-- TXLOG:END -->

## Cấu Hình & Chạy Local

1. Cài đặt dependencies cho toàn bộ workspace (`offchain` + `web`):
   ```bash
   npm run setup
   ```
2. Sao chép `cp .env.example .env` và điền `DEMETER_BLOCKFROST_URL`, `DEMETER_API_KEY` (hoặc `PROVIDER=blockfrost` kèm `BLOCKFROST_PROJECT_ID` Preprod). Lưu ý: `E2E_MNEMONIC` chỉ dùng khi chạy script CLI `npm run e2e`, **không bắt buộc** khi chạy bộ kiểm thử hoặc Web UI (Web UI kết nối trực tiếp ví CIP-30).
3. Chạy kiểm thử toàn diện (Aiken on-chain + Vitest off-chain + TypeScript typecheck):
   ```bash
   npm run test:all
   ```
4. Chạy Web UI tại `http://localhost:3000`:
   ```bash
   cd web && npm run dev
   ```
   Proxy `/api/blockfrost/[...path]` chạy phía server nên API key không lộ ra trình duyệt. UI mặc định trỏ sẵn tới Oracle Seed Preprod (`1cb4b96050f31d55397704a13f9be46d1a922a13bdd82a6f3534f9f055d839a8`, index `2`).

## Kịch Bản Demo (3–5 Phút)

1. **Subscriber Portal:** Kết nối ví CIP-30 Preprod → Đăng ký gói (trả 10 ADA kỳ 1 + nạp ngân sách Vault) → Xem thẻ CIP-68 (`Member #n`, hạng `Bronze`, đếm ngược) → Thực hiện `TopUp` / `TopUp hộ` theo `Member #n` → `Cancel` hoàn toàn bộ số dư.
2. **Provider Dashboard:** Xem danh sách thuê bao phân loại 3 trạng thái (`Còn hạn`, `Đến hạn - Đủ số dư`, `Đến hạn - Thiếu số dư`) → Bấm **Thu phí đơn lẻ** hoặc **Batch Collect** gộp nhiều gói đến hạn trong 1 giao dịch duy nhất.
