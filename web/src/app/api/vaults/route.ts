import { NextRequest, NextResponse } from 'next/server';
import { deserializeDatum } from '@meshsdk/core';
import { resolveUpstreamConfig, UpstreamConfigError } from '../../../../../offchain/src/upstream';

const CIP68_REF_PREFIX = '000643b0';
const POLICY_ID_RE = /^[0-9a-fA-F]{56}$/;

async function isBlockfrostNotFound(res: Response): Promise<boolean> {
  if (res.status !== 404) return false;
  try {
    const data = (await res.json()) as { status_code?: unknown };
    return data?.status_code === 404;
  } catch {
    return false;
  }
}

function upstreamErrorResponse(status: number) {
  return NextResponse.json(
    { error: `Upstream request failed with status ${status}`, vaults: [] },
    { status },
  );
}

export async function GET(req: NextRequest) {
  const rawPolicyId = req.nextUrl.searchParams.get('policyId')?.trim() || '';
  if (!POLICY_ID_RE.test(rawPolicyId)) {
    return NextResponse.json(
      { error: 'Invalid policyId: expected 56 hex characters', vaults: [] },
      { status: 400 },
    );
  }
  const policyId = rawPolicyId.toLowerCase();

  let baseUrl: string;
  let headers: Record<string, string>;
  try {
    ({ baseUrl, headers } = resolveUpstreamConfig(process.env));
  } catch (err) {
    const message =
      err instanceof UpstreamConfigError ? err.message : 'Upstream configuration error';
    return NextResponse.json({ error: message, vaults: [] }, { status: 500 });
  }

  try {
    const assetsRes = await fetch(`${baseUrl}/assets/policy/${policyId}`, {
      headers,
      cache: 'no-store',
    });
    if (await isBlockfrostNotFound(assetsRes)) {
      return NextResponse.json({ vaults: [] });
    }
    if (!assetsRes.ok) {
      return upstreamErrorResponse(assetsRes.status);
    }

    const assets = (await assetsRes.json()) as Array<{ asset: string; quantity: string }>;
    const refAssets = assets.filter(
      (a) => a.asset.toLowerCase().startsWith(policyId + CIP68_REF_PREFIX) && a.quantity === '1',
    );

    const vaults = [];
    for (const item of refAssets) {
      const addrRes = await fetch(`${baseUrl}/assets/${item.asset}/addresses`, {
        headers,
        cache: 'no-store',
      });
      if (await isBlockfrostNotFound(addrRes)) continue;
      if (!addrRes.ok) {
        return upstreamErrorResponse(addrRes.status);
      }

      const addrs = (await addrRes.json()) as Array<{ address: string; quantity: string }>;
      if (!addrs.length) continue;
      const addr = addrs[0].address;

      const utxoRes = await fetch(`${baseUrl}/addresses/${addr}/utxos/${item.asset}`, {
        headers,
        cache: 'no-store',
      });
      if (await isBlockfrostNotFound(utxoRes)) continue;
      if (!utxoRes.ok) {
        return upstreamErrorResponse(utxoRes.status);
      }

      const utxos = (await utxoRes.json()) as Array<{
        tx_hash: string;
        output_index: number;
        amount: Array<{ unit: string; quantity: string }>;
        inline_datum?: string;
      }>;
      if (!utxos.length || !utxos[0].inline_datum) continue;

      const u = utxos[0];
      const d = deserializeDatum(u.inline_datum!);
      const extra = d.fields[2];
      const memberId = Number(extra.fields[0].int);
      const paidPeriods = Number(extra.fields[1].int);
      const nextDueMs = Number(extra.fields[2].int);
      const lovelace = u.amount.find((a) => a.unit === 'lovelace')?.quantity || '0';

      vaults.push({
        txHash: u.tx_hash,
        outputIndex: u.output_index,
        address: addr,
        lovelace,
        memberId,
        paidPeriods,
        nextDueMs,
        plutusData: u.inline_datum,
        amount: u.amount,
      });
    }

    vaults.sort((a, b) => a.memberId - b.memberId);
    return NextResponse.json({ vaults });
  } catch {
    return NextResponse.json(
      { error: 'Failed to fetch vaults from upstream', vaults: [] },
      { status: 502 },
    );
  }
}
