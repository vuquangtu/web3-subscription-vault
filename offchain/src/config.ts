export const CYCLE_MS = 600_000; // 10 minutes
export const MAX_WINDOW_MS = 180_000; // 3 minutes (on-chain constant)
export const BASE_FEE_LOVELACE = 10_000_000n; // 10 ADA
export const MIN_VAULT_LOVELACE = 2_000_000n; // 2 ADA min-UTxO for continuing Vault

// Preprod slot/time conversion constants (browser-safe)
export const PREPROD_ZERO_TIME_MS = 1_655_769_600_000;
export const PREPROD_ZERO_SLOT = 86_400;
export const PREPROD_SLOT_LENGTH_MS = 1_000;

// Off-chain validity window and replica lag safety constants
export const SAFETY_MS = 20_000;
export const TIP_REPLICA_BUFFER_MS = 5_000;
export const BACK_MS = 30_000;
export const WIDTH_MS = 160_000; // <= 180_000
export const MIN_REMAINING_TTL_MS = 60_000;

export function toHexUtf8(str: string): string {
  return Array.from(new TextEncoder().encode(str))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const ORACLE_TOKEN_NAME = 'SV_ORACLE';
export const ORACLE_TOKEN_NAME_HEX = toHexUtf8(ORACLE_TOKEN_NAME);

export const CIP68_REF_PREFIX = '000643b0';
export const CIP68_USER_PREFIX = '000de140';

export const PREPROD_EXPLORER_TX = 'https://preprod.cardanoscan.io/transaction/';
