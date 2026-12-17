'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserWallet } from '@meshsdk/core';
import {
  VaultItem,
  calculateFee,
  classifyVaultStatus,
  compileVaultScripts,
  discountPercent,
  formatAda,
  formatTxError,
  isSamePaymentKey,
  submitBatchCollect,
  submitCancel,
  submitSubscribe,
  submitTopUp,
  tierName,
} from '@/lib/vaultClient';

const DEFAULT_PROVIDER_ADDR =
  process.env.NEXT_PUBLIC_PROVIDER_ADDRESS ||
  'addr_test1qpty6rg7295dzmnxmextxa5e80mnhrwmh5uya2txwg0h8dalxagclgmhkuujec4a4fgsd5x6cdqd5rmjjy2vl44jw9ksql272w';
const DEFAULT_ORACLE_SEED_TX =
  process.env.NEXT_PUBLIC_ORACLE_SEED_TX_HASH ||
  '1cb4b96050f31d55397704a13f9be46d1a922a13bdd82a6f3534f9f055d839a8';
const DEFAULT_ORACLE_SEED_IDX = Number(
  process.env.NEXT_PUBLIC_ORACLE_SEED_OUTPUT_INDEX || '2',
);

function formatCountdown(nextDueMs: number, nowMs: number): string {
  const diff = nextDueMs - nowMs;
  if (diff <= 0) return 'Đã đến hạn';
  const totalSec = Math.floor(diff / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export default function HomePage() {
  const [tab, setTab] = useState<'subscriber' | 'provider'>('subscriber');
  const [availableWallets, setAvailableWallets] = useState<Array<{ name: string; icon: string }>>([]);
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [walletName, setWalletName] = useState<string>('');
  const [walletAddr, setWalletAddr] = useState<string>('');
  const [heldAssets, setHeldAssets] = useState<Set<string>>(new Set());

  const [providerAddr, setProviderAddr] = useState(DEFAULT_PROVIDER_ADDR);
  const [oracleSeedTx, setOracleSeedTx] = useState(DEFAULT_ORACLE_SEED_TX);
  const [oracleSeedIdx, setOracleSeedIdx] = useState(DEFAULT_ORACLE_SEED_IDX);

  const [vaults, setVaults] = useState<VaultItem[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [subPrepaidAda, setSubPrepaidAda] = useState('25');
  const [topUpByMember, setTopUpByMember] = useState<Record<number, string>>({});
  const [searchMemberId, setSearchMemberId] = useState('');
  const [giftTopUpAda, setGiftTopUpAda] = useState('10');

  const isSubmittingRef = useRef(false);
  const refreshTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const scripts = useMemo(() => {
    try {
      return compileVaultScripts({
        oracleSeedTxHash: oracleSeedTx,
        oracleSeedOutputIndex: oracleSeedIdx,
        providerAddress: providerAddr,
      });
    } catch {
      return null;
    }
  }, [oracleSeedTx, oracleSeedIdx, providerAddr]);

  useEffect(() => {
    setAvailableWallets(BrowserWallet.getInstalledWallets());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      refreshTimersRef.current.forEach((t) => clearTimeout(t));
      refreshTimersRef.current = [];
    };
  }, []);

  const refreshAll = useCallback(async () => {
    if (!scripts) return;
    try {
      const res = await fetch(`/api/vaults?policyId=${scripts.vaultScriptHash}`);
      const data = (await res.json()) as { vaults?: VaultItem[]; error?: string };
      if (!res.ok) {
        setNotice({
          kind: 'err',
          text: data.error || `Không thể tải danh sách Vault (HTTP ${res.status}).`,
        });
        return;
      }
      setVaults(data.vaults || []);
      if (wallet) {
        try {
          const assets = await wallet.getAssets();
          setHeldAssets(new Set(assets.map((a) => a.unit)));
        } catch {
          // Ignore transient wallet asset refresh errors
        }
      }
      setNotice((prev) => (prev?.kind === 'err' ? null : prev));
    } catch (err) {
      setNotice({
        kind: 'err',
        text: formatTxError(err),
      });
    }
  }, [scripts, wallet]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const connectWallet = async (name: string) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    try {
      setPendingAction(`connect:${name}`);
      setNotice(null);
      const w = await BrowserWallet.enable(name);
      const netId = await w.getNetworkId();
      if (netId !== 0) {
        throw new Error('Vui lòng chuyển ví CIP-30 sang mạng Cardano Preprod (networkId = 0).');
      }
      const addr = await w.getChangeAddress();
      const assets = await w.getAssets();
      setWallet(w);
      setWalletName(name);
      setWalletAddr(addr);
      setHeldAssets(new Set(assets.map((a) => a.unit)));
    } catch (err) {
      setNotice({
        kind: 'err',
        text: formatTxError(err),
      });
    } finally {
      isSubmittingRef.current = false;
      setPendingAction(null);
    }
  };

  const myVaults = useMemo(() => {
    if (!scripts) return [];
    return vaults.filter((v) => {
      const suffix = Array.from(new TextEncoder().encode(String(v.memberId)))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const userUnit = `${scripts.vaultScriptHash}000de140${suffix}`;
      return heldAssets.has(userUnit);
    });
  }, [vaults, heldAssets, scripts]);

  const searchedVault = useMemo(() => {
    const id = Number(searchMemberId);
    if (!id || Number.isNaN(id)) return null;
    return vaults.find((v) => v.memberId === id) || null;
  }, [vaults, searchMemberId]);

  const dueSufficientVaults = useMemo(
    () => vaults.filter((v) => classifyVaultStatus(v, nowMs) === 'DUE_SUFFICIENT'),
    [vaults, nowMs],
  );

  const isProviderWallet = useMemo(
    () => (walletAddr && providerAddr ? isSamePaymentKey(walletAddr, providerAddr) : false),
    [walletAddr, providerAddr],
  );

  const runAction = async (key: string, fn: () => Promise<string>) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    try {
      setPendingAction(key);
      setNotice(null);
      const txHash = await fn();
      setNotice({
        kind: 'ok',
        text: `Giao dịch đã gửi thành công! TxHash: ${txHash}`,
      });
      refreshTimersRef.current.forEach((t) => clearTimeout(t));
      refreshTimersRef.current = [
        setTimeout(() => void refreshAll(), 5_000),
        setTimeout(() => void refreshAll(), 20_000),
      ];
    } catch (err) {
      setNotice({
        kind: 'err',
        text: formatTxError(err),
      });
    } finally {
      isSubmittingRef.current = false;
      setPendingAction(null);
    }
  };

  return (
    <main className="container">
      <header className="header">
        <div>
          <h1 style={{ margin: 0, fontSize: 24 }}>Web3 Subscription Vault</h1>
          <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 14 }}>
            Cardano Preprod · Plutus V3 · CIP-68 Dynamic Membership · Withdraw-Zero Batch Collect
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {walletAddr ? (
            <span className="badge status-ACTIVE">
              {walletName}: {walletAddr.slice(0, 14)}...{walletAddr.slice(-8)}
            </span>
          ) : availableWallets.length > 0 ? (
            availableWallets.map((w) => (
              <button
                key={w.name}
                className="btn"
                disabled={!!pendingAction}
                onClick={() => connectWallet(w.name)}
              >
                Kết nối {w.name}
              </button>
            ))
          ) : (
            <span style={{ color: 'var(--muted)', fontSize: 13 }}>
              Chưa phát hiện ví CIP-30 (Eternl / Lace / Nami)
            </span>
          )}
        </div>
      </header>

      {notice && (
        <div
          className="card"
          style={{
            borderColor: notice.kind === 'ok' ? 'var(--green)' : 'var(--red)',
            color: notice.kind === 'ok' ? '#86efac' : '#fca5a5',
          }}
        >
          {notice.text}
        </div>
      )}

      <div className="tabs">
        <button
          className={`btn ${tab === 'subscriber' ? '' : 'btn-secondary'}`}
          onClick={() => setTab('subscriber')}
        >
          Cổng Khách hàng (Subscriber)
        </button>
        <button
          className={`btn ${tab === 'provider' ? '' : 'btn-secondary'}`}
          onClick={() => setTab('provider')}
        >
          Bảng điều khiển Nhà cung cấp (Provider)
        </button>
        <button className="btn btn-secondary" onClick={refreshAll} disabled={!!pendingAction}>
          Làm mới dữ liệu
        </button>
      </div>

      <details className="card">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
          Cấu hình Hợp đồng (Preprod Deployment)
        </summary>
        <div className="grid" style={{ marginTop: 12 }}>
          <label>
            Provider Address
            <input
              className="input"
              value={providerAddr}
              onChange={(e) => setProviderAddr(e.target.value)}
            />
          </label>
          <label>
            Oracle Seed TxHash
            <input
              className="input"
              value={oracleSeedTx}
              onChange={(e) => setOracleSeedTx(e.target.value)}
            />
          </label>
          <label>
            Oracle Seed OutputIndex
            <input
              className="input"
              type="number"
              value={oracleSeedIdx}
              onChange={(e) => setOracleSeedIdx(Number(e.target.value))}
            />
          </label>
        </div>
      </details>

      {tab === 'subscriber' && (
        <>
          <div className="grid">
            <section className="card">
              <h2 style={{ marginTop: 0 }}>Đăng ký gói mới (Subscribe)</h2>
              <p style={{ color: 'var(--muted)', fontSize: 14 }}>
                Thanh toán ngay kỳ 1 (10 ADA) cho Provider + nạp ngân sách trả trước vào Vault. Chu kỳ: 10 phút.
              </p>
              <label>
                Ngân sách nạp vào Vault (tADA, tối thiểu 2)
                <input
                  className="input"
                  type="number"
                  min="2"
                  value={subPrepaidAda}
                  onChange={(e) => setSubPrepaidAda(e.target.value)}
                />
              </label>
              <button
                className="btn"
                style={{ marginTop: 14 }}
                disabled={!wallet || !scripts || !!pendingAction}
                onClick={() =>
                  wallet &&
                  scripts &&
                  runAction('subscribe', () =>
                    submitSubscribe(wallet, scripts, Number(subPrepaidAda)),
                  )
                }
              >
                {pendingAction === 'subscribe' ? 'Đang xử lý...' : 'Đăng ký ngay'}
              </button>
            </section>

            <section className="card">
              <h2 style={{ marginTop: 0 }}>Nạp hộ theo Member # (TopUp hộ)</h2>
              <label>
                Nhập số thứ tự thẻ (ví dụ: 1, 2, 3...)
                <input
                  className="input"
                  type="number"
                  min="1"
                  placeholder="Member #"
                  value={searchMemberId}
                  onChange={(e) => setSearchMemberId(e.target.value)}
                />
              </label>
              {searchedVault && (
                <div style={{ marginTop: 12, fontSize: 14 }}>
                  <div>
                    <strong>Member #{searchedVault.memberId}</strong> ·{' '}
                    <span className={`badge badge-${tierName(searchedVault.paidPeriods)}`}>
                      {tierName(searchedVault.paidPeriods)}
                    </span>{' '}
                    · Số dư: {formatAda(searchedVault.lovelace)} tADA
                  </div>
                  <label style={{ display: 'block', marginTop: 8 }}>
                    Số tADA nạp thêm
                    <input
                      className="input"
                      type="number"
                      min="1"
                      value={giftTopUpAda}
                      onChange={(e) => setGiftTopUpAda(e.target.value)}
                    />
                  </label>
                  <button
                    className="btn"
                    style={{ marginTop: 10 }}
                    disabled={!wallet || !scripts || !!pendingAction}
                    onClick={() =>
                      wallet &&
                      scripts &&
                      runAction(`gift:${searchedVault.memberId}`, () =>
                        submitTopUp(wallet, scripts, searchedVault, Number(giftTopUpAda)),
                      )
                    }
                  >
                    Nạp hộ Member #{searchedVault.memberId}
                  </button>
                </div>
              )}
            </section>
          </div>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>Thẻ Hội Viên CIP-68 của bạn ({myVaults.length})</h2>
            {myVaults.length === 0 ? (
              <p style={{ color: 'var(--muted)' }}>
                {wallet
                  ? 'Ví hiện tại chưa sở hữu thẻ Member NFT (222) nào.'
                  : 'Hãy kết nối ví CIP-30 để xem thẻ hội viên của bạn.'}
              </p>
            ) : (
              <div className="grid">
                {myVaults.map((v) => {
                  const tier = tierName(v.paidPeriods);
                  const cardTopUpAda = topUpByMember[v.memberId] ?? '10';
                  return (
                    <div key={v.memberId} className="card" style={{ marginBottom: 0 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <strong>Member #{v.memberId}</strong>
                        <span className={`badge badge-${tier}`}>
                          {tier} (-{discountPercent(v.paidPeriods)}%)
                        </span>
                      </div>
                      <p style={{ margin: '10px 0 4px' }}>
                        Số kỳ đã trả: <strong>{v.paidPeriods}</strong>
                      </p>
                      <p style={{ margin: '4px 0' }}>
                        Số dư Vault: <strong>{formatAda(v.lovelace)} tADA</strong>
                      </p>
                      <p style={{ margin: '4px 0 12px', color: 'var(--accent)' }}>
                        Đếm ngược kỳ kế: <strong>{formatCountdown(v.nextDueMs, nowMs)}</strong>
                      </p>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <input
                          className="input"
                          style={{ width: 90, marginTop: 0 }}
                          type="number"
                          min="1"
                          value={cardTopUpAda}
                          onChange={(e) =>
                            setTopUpByMember((prev) => ({
                              ...prev,
                              [v.memberId]: e.target.value,
                            }))
                          }
                        />
                        <button
                          className="btn"
                          disabled={!!pendingAction}
                          onClick={() =>
                            wallet &&
                            scripts &&
                            runAction(`topup:${v.memberId}`, () =>
                              submitTopUp(wallet, scripts, v, Number(cardTopUpAda)),
                            )
                          }
                        >
                          TopUp
                        </button>
                        <button
                          className="btn btn-danger"
                          disabled={!!pendingAction}
                          onClick={() =>
                            wallet &&
                            scripts &&
                            runAction(`cancel:${v.memberId}`, () =>
                              submitCancel(wallet, scripts, v),
                            )
                          }
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {tab === 'provider' && (
        <section className="card">
          {walletAddr && !isProviderWallet && (
            <div
              className="card"
              style={{
                borderColor: 'var(--red)',
                color: '#fca5a5',
                marginBottom: 16,
              }}
            >
              Cảnh báo: Ví đang kết nối không khớp với Provider Address đã cấu hình. Vui lòng chuyển sang đúng ví Nhà cung cấp để thực hiện Thu phí hoặc Batch Collect.
            </div>
          )}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              marginBottom: 16,
            }}
          >
            <div>
              <h2 style={{ margin: 0 }}>Danh sách Thuê bao ({vaults.length})</h2>
              <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 14 }}>
                Đủ điều kiện Batch Collect: <strong>{dueSufficientVaults.length}</strong> gói (Withdraw-Zero O(N))
              </p>
            </div>
            <button
              className="btn"
              disabled={
                !wallet ||
                !scripts ||
                !isProviderWallet ||
                dueSufficientVaults.length === 0 ||
                !!pendingAction
              }
              onClick={() =>
                wallet &&
                scripts &&
                runAction('batch', () => submitBatchCollect(wallet, scripts, dueSufficientVaults))
              }
            >
              {pendingAction === 'batch'
                ? 'Đang thu hàng loạt...'
                : `Batch Collect (${dueSufficientVaults.length} gói)`}
            </button>
          </div>

          <div className="grid">
            {vaults.map((v) => {
              const status = classifyVaultStatus(v, nowMs);
              const tier = tierName(v.paidPeriods);
              const nextFee = calculateFee(v.paidPeriods + 1);
              const statusLabel =
                status === 'ACTIVE'
                  ? 'Còn hạn'
                  : status === 'DUE_SUFFICIENT'
                    ? 'Đến hạn (Đủ số dư)'
                    : 'Đến hạn (Thiếu số dư)';
              return (
                <div key={v.memberId} className="card" style={{ marginBottom: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong>Member #{v.memberId}</strong>
                    <span className={`badge status-${status}`}>{statusLabel}</span>
                  </div>
                  <p style={{ margin: '8px 0 4px' }}>
                    Hạng: <span className={`badge badge-${tier}`}>{tier}</span> · Kỳ: {v.paidPeriods}
                  </p>
                  <p style={{ margin: '4px 0' }}>
                    Số dư: <strong>{formatAda(v.lovelace)} tADA</strong> (Phí kỳ tới:{' '}
                    {formatAda(nextFee)} tADA)
                  </p>
                  <p style={{ margin: '4px 0 12px', color: 'var(--muted)', fontSize: 13 }}>
                    {formatCountdown(v.nextDueMs, nowMs)}
                  </p>
                  <button
                    className="btn"
                    disabled={
                      !wallet ||
                      !scripts ||
                      !isProviderWallet ||
                      status !== 'DUE_SUFFICIENT' ||
                      !!pendingAction
                    }
                    onClick={() =>
                      wallet &&
                      scripts &&
                      runAction(`charge:${v.memberId}`, () =>
                        submitBatchCollect(wallet, scripts, [v]),
                      )
                    }
                  >
                    Thu phí đơn lẻ
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </main>
  );
}
