import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { MeshWallet } from '@meshsdk/core';
import { createProviderFromEnv } from '../src/provider.js';
import { loadWalletByAccount } from '../src/wallet.js';

const envPath = path.resolve(process.cwd(), '../.env');
dotenv.config({ path: envPath });

async function main() {
  let mnemonic = process.env.E2E_MNEMONIC?.trim();
  if (!mnemonic) {
    const words = MeshWallet.brew() as string[];
    mnemonic = words.join(' ');
    const line = `E2E_MNEMONIC="${mnemonic}"\n`;
    if (fs.existsSync(envPath)) {
      const existing = fs.readFileSync(envPath, 'utf8');
      if (/^E2E_MNEMONIC=/m.test(existing)) {
        fs.writeFileSync(
          envPath,
          existing.replace(/^E2E_MNEMONIC=.*$/m, line.trimEnd()),
          { mode: 0o600 },
        );
      } else {
        fs.appendFileSync(envPath, `\n${line}`, { mode: 0o600 });
      }
    } else {
      fs.writeFileSync(envPath, line, { mode: 0o600 });
    }
    console.log('Generated new E2E_MNEMONIC and saved to .env (mode 600).');
  }

  let provider;
  try {
    provider = createProviderFromEnv(process.env);
  } catch {
    provider = undefined;
  }

  for (const idx of [0, 1, 2] as const) {
    const w = await loadWalletByAccount(mnemonic, idx, provider);
    let adaStr = 'offline';
    if (provider) {
      try {
        const utxos = await w.wallet.getUtxos();
        const total = utxos.reduce((acc, u) => {
          const lov = u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0';
          return acc + BigInt(lov);
        }, 0n);
        adaStr = `${(Number(total) / 1e6).toFixed(2)} tADA (${utxos.length} UTxOs)`;
      } catch {
        adaStr = 'query_error';
      }
    }
    console.log(`Account ${idx} (${w.role}): ${w.address} | ${adaStr}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
