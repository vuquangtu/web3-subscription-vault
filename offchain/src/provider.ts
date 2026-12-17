import { BlockfrostProvider, IFetcher, ISubmitter, IEvaluator } from '@meshsdk/core';
import { resolveUpstreamConfig, UpstreamProviderKind } from './upstream.js';

export type ProviderKind = UpstreamProviderKind;

export interface ProviderConfig {
  provider: ProviderKind;
  demeterUrl?: string;
  demeterApiKey?: string;
  blockfrostUrl?: string;
  blockfrostProjectId?: string;
}

export type SubscriptionProvider = IFetcher & ISubmitter & IEvaluator;

export function createProviderFromEnv(env: NodeJS.ProcessEnv = process.env): BlockfrostProvider {
  const config = resolveUpstreamConfig(env);
  const bf = new BlockfrostProvider(config.baseUrl);
  const internal = bf as unknown as {
    _axiosInstance?: { defaults: { headers: { common: Record<string, string> } } };
    _network?: string;
  };
  if (internal._axiosInstance?.defaults?.headers?.common) {
    Object.assign(internal._axiosInstance.defaults.headers.common, config.headers);
  }
  internal._network = 'preprod';
  return bf;
}
