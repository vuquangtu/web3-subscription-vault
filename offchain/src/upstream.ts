export type UpstreamProviderKind = 'demeter' | 'blockfrost';

export interface ResolvedUpstreamConfig {
  provider: UpstreamProviderKind;
  baseUrl: string;
  headers: Record<string, string>;
}

export class UpstreamConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamConfigError';
  }
}

const DEFAULT_BLOCKFROST_PREPROD_URL = 'https://cardano-preprod.blockfrost.io/api/v0';
const DEMETER_PLACEHOLDER_KEY = 'your_demeter_api_key_here';
const BLOCKFROST_PREPROD_PROJECT_ID_RE = /^preprod[a-zA-Z0-9]+$/;
const FORBIDDEN_NETWORK_RE = /(mainnet|preview|sanchonet)/i;

function validatePreprodUrl(rawUrl: string, envName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UpstreamConfigError(`${envName} must be a valid HTTP(S) URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UpstreamConfigError(`${envName} must use http or https protocol`);
  }

  const normalized = parsed.toString().replace(/\/+$/, '');
  if (FORBIDDEN_NETWORK_RE.test(normalized)) {
    throw new UpstreamConfigError(
      `${envName} must target Cardano preprod (non-preprod network is forbidden)`,
    );
  }

  if (!normalized.toLowerCase().includes('preprod')) {
    throw new UpstreamConfigError(`${envName} must target Cardano preprod`);
  }

  return normalized;
}

export function resolveUpstreamConfig(
  env: Record<string, string | undefined> = process.env,
): ResolvedUpstreamConfig {
  const rawProvider = env.PROVIDER?.trim();
  const provider = rawProvider ? rawProvider.toLowerCase() : 'demeter';

  if (provider !== 'demeter' && provider !== 'blockfrost') {
    throw new UpstreamConfigError(
      'Invalid PROVIDER: expected "demeter" or "blockfrost"',
    );
  }

  if (provider === 'demeter') {
    const rawUrl = env.DEMETER_BLOCKFROST_URL?.trim();
    if (!rawUrl) {
      throw new UpstreamConfigError(
        'Missing DEMETER_BLOCKFROST_URL for PROVIDER=demeter',
      );
    }
    const baseUrl = validatePreprodUrl(rawUrl, 'DEMETER_BLOCKFROST_URL');

    const apiKey = env.DEMETER_API_KEY?.trim();
    if (!apiKey || apiKey === DEMETER_PLACEHOLDER_KEY) {
      throw new UpstreamConfigError(
        'Missing or placeholder DEMETER_API_KEY for PROVIDER=demeter',
      );
    }

    return {
      provider: 'demeter',
      baseUrl,
      headers: { 'dmtr-api-key': apiKey },
    };
  }

  const projectId = env.BLOCKFROST_PROJECT_ID?.trim();
  if (!projectId || !BLOCKFROST_PREPROD_PROJECT_ID_RE.test(projectId)) {
    throw new UpstreamConfigError(
      'Missing or invalid BLOCKFROST_PROJECT_ID: expected preprod project ID',
    );
  }

  const rawBfUrl = env.BLOCKFROST_URL?.trim() || DEFAULT_BLOCKFROST_PREPROD_URL;
  const baseUrl = validatePreprodUrl(rawBfUrl, 'BLOCKFROST_URL');

  return {
    provider: 'blockfrost',
    baseUrl,
    headers: { project_id: projectId },
  };
}
