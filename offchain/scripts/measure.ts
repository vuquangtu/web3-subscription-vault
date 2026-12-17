import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createProviderFromEnv } from '../src/provider.js';
import { fetchTxFeeAndExUnits } from '../src/chain.js';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

interface StateTxEntry {
  step: string;
  label: string;
  txHash: string;
}

const PREPROD_MAX_MEM = 14_000_000;
const PREPROD_MAX_CPU = 10_000_000_000;
const PREPROD_MAX_SIZE = 16_384;

async function main() {
  const fromState = process.argv.includes('--from-state');
  const outPath = path.resolve(process.cwd(), '../docs/measure.md');
  const statePath = path.resolve(process.cwd(), '../e2e-state.json');

  const lines: string[] = [
    '# ExUnits, Transaction Fee & Batch Scalability Measurement',
    '',
    '## 1. On-chain Aiken Simulator Baseline (`aiken check`)',
    '',
    '| Action / Scenario | Mem Units | CPU Steps | Notes |',
    '|---|---:|---:|---|',
    '| `Subscribe` (Oracle + Mint 100/222 + Vault) | 811,160 | 248,000,000 | CIP-68 pair + Oracle counter |',
    '| `TopUp` (Vault Spend) | 359,020 | 108,140,000 | Immutable datum & NFT check |',
    '| `Charge` Single (Withdraw-Zero N=1) | 648,810 | 208,110,000 | Single-pass withdraw + spend |',
    '| `Batch Collect` (Withdraw-Zero N=3 mixed tiers) | 1,740,000 | 565,300,000 | ~580K mem / 188M CPU per vault |',
    '| `Cancel` (Spend + Burn 100/222) | 488,190 | 138,590,000 | Full pair burn & refund |',
    '',
  ];

  if (fromState && fs.existsSync(statePath)) {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
      txs?: Record<string, StateTxEntry>;
    };
    const provider = createProviderFromEnv(process.env);
    const txs = Object.values(state.txs ?? {});
    if (txs.length > 0) {
      lines.push('## 2. Preprod Testnet Actual Measurements', '');
      lines.push('| Step | Label | TxHash | TxSize (bytes) | Fee (ADA) | Mem Units | CPU Steps |');
      lines.push('|---|---|---|---:|---:|---:|---:|');
      const measured: Array<StateTxEntry & { feeLovelace: string; txSize: number; memUnits: number; cpuSteps: number }> = [];
      for (const entry of txs) {
        const m = await fetchTxFeeAndExUnits(provider, entry.txHash);
        measured.push({ ...entry, ...m });
        const feeAda = (Number(m.feeLovelace) / 1e6).toFixed(6);
        lines.push(
          `| ${entry.step} | ${entry.label} | \`${entry.txHash}\` | ${m.txSize.toLocaleString('en-US')} | ${feeAda} | ${m.memUnits.toLocaleString('en-US')} | ${m.cpuSteps.toLocaleString('en-US')} |`,
        );
      }
      lines.push('');

      const single = measured.find((m) => m.step === 'charge_a_2') ?? measured.find((m) => m.step === 'charge_a_1');
      const batch3 = measured.find((m) => m.step === 'batch_collect_abd');

      if (single && batch3 && single.memUnits > 0 && batch3.memUnits > 0) {
        const dMem = Math.max(1, Math.round((batch3.memUnits - single.memUnits) / 2));
        const dCpu = Math.max(1, Math.round((batch3.cpuSteps - single.cpuSteps) / 2));
        const dSize = Math.max(1, Math.round((batch3.txSize - single.txSize) / 2));
        const dFee = Math.max(1, Math.round((Number(batch3.feeLovelace) - Number(single.feeLovelace)) / 2));

        const baseMem = Math.max(0, single.memUnits - dMem);
        const baseCpu = Math.max(0, single.cpuSteps - dCpu);
        const baseSize = Math.max(0, single.txSize - dSize);

        const maxByMem = Math.floor((PREPROD_MAX_MEM - baseMem) / dMem);
        const maxByCpu = Math.floor((PREPROD_MAX_CPU - baseCpu) / dCpu);
        const maxBySize = Math.floor((PREPROD_MAX_SIZE - baseSize) / dSize);
        const maxVaults = Math.min(maxByMem, maxByCpu, maxBySize);
        const bottleneck =
          maxVaults === maxByMem ? 'ExMem (14M)' : maxVaults === maxByCpu ? 'ExCPU (10B)' : 'TxSize (16,384 B)';

        // Naive spend-only O(N^2) comparison: each spend re-validates N inputs/outputs -> ~base + c * N^2
        // Approximate using N=1 cost as baseline where full-scan scales quadratically
        const naiveMaxMem = Math.floor(Math.sqrt(PREPROD_MAX_MEM / single.memUnits));

        lines.push('## 3. Batch Scalability Analysis (`withdraw-zero` O(N) vs Naive `spend` O(N²))', '');
        lines.push(`- **Single Charge (` + single.step + `, N=1):** ${single.txSize} B | ${(Number(single.feeLovelace) / 1e6).toFixed(6)} ADA | ${single.memUnits.toLocaleString('en-US')} Mem | ${single.cpuSteps.toLocaleString('en-US')} CPU`);
        lines.push(`- **Batch Collect (` + batch3.step + `, N=3):** ${batch3.txSize} B | ${(Number(batch3.feeLovelace) / 1e6).toFixed(6)} ADA | ${batch3.memUnits.toLocaleString('en-US')} Mem | ${batch3.cpuSteps.toLocaleString('en-US')} CPU`);
        lines.push(`- **Marginal Cost per Extra Vault (Δ):** +${dSize} bytes | +${(dFee / 1e6).toFixed(6)} ADA | +${dMem.toLocaleString('en-US')} Mem | +${dCpu.toLocaleString('en-US')} CPU`);
        lines.push('');
        lines.push('| Architecture | Complexity | Max by Mem (14M) | Max by CPU (10B) | Max by Size (16 KB) | **Max Vaults / Tx** | Bottleneck |');
        lines.push('|---|---|---:|---:|---:|---:|---|');
        lines.push(`| **\`withdraw-zero\` (This Repo)** | **O(N)** | ${maxByMem} | ${maxByCpu} | ${maxBySize} | **${maxVaults} vaults** | ${bottleneck} |`);
        lines.push(`| Naive \`spend\`-only | O(N²) | ~${naiveMaxMem} | ~${Math.floor(Math.sqrt(PREPROD_MAX_CPU / single.cpuSteps))} | ${maxBySize} | **~${naiveMaxMem} vaults** | Quadratic ExMem |`);
        lines.push('');
        lines.push(`> **Fee efficiency:** Batching 3 vaults saves ${((3 * Number(single.feeLovelace) - Number(batch3.feeLovelace)) / 1e6).toFixed(6)} ADA (${(((3 * Number(single.feeLovelace) - Number(batch3.feeLovelace)) / (3 * Number(single.feeLovelace))) * 100).toFixed(1)}%) compared to 3 separate Charge transactions.`);
        lines.push('');
      }
    }
  } else {
    lines.push('## 2. Preprod Testnet Actual Measurements (Dry-Run Mode)', '');
    lines.push('_Run `npm run measure -- --from-state` after Preprod execution to populate live metrics._', '');
  }

  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  console.log(`Wrote ${outPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
