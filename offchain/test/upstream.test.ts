import { describe, expect, it } from 'vitest';
import {
  resolveUpstreamConfig,
  UpstreamConfigError,
} from '../src/upstream.js';

describe('resolveUpstreamConfig', () => {
  it('resolves valid demeter preprod config by default', () => {
    const cfg = resolveUpstreamConfig({
      DEMETER_BLOCKFROST_URL: 'https://cardano-preprod.blockfrost-m1.demeter.run/',
      DEMETER_API_KEY: 'fake_demeter_key_123',
    });

    expect(cfg).toEqual({
      provider: 'demeter',
      baseUrl: 'https://cardano-preprod.blockfrost-m1.demeter.run',
      headers: { 'dmtr-api-key': 'fake_demeter_key_123' },
    });
  });

  it('resolves valid blockfrost preprod config with default URL', () => {
    const cfg = resolveUpstreamConfig({
      PROVIDER: 'blockfrost',
      BLOCKFROST_PROJECT_ID: 'preprodFake12345',
    });

    expect(cfg).toEqual({
      provider: 'blockfrost',
      baseUrl: 'https://cardano-preprod.blockfrost.io/api/v0',
      headers: { project_id: 'preprodFake12345' },
    });
  });

  it('resolves valid blockfrost preprod config with custom preprod URL', () => {
    const cfg = resolveUpstreamConfig({
      PROVIDER: 'BLOCKFROST',
      BLOCKFROST_URL: 'https://custom-preprod.example.com/api/v0///',
      BLOCKFROST_PROJECT_ID: 'preprodCustomId987',
    });

    expect(cfg).toEqual({
      provider: 'blockfrost',
      baseUrl: 'https://custom-preprod.example.com/api/v0',
      headers: { project_id: 'preprodCustomId987' },
    });
  });

  it('rejects unsupported PROVIDER without leaking value', () => {
    const secretLikeProvider = 'koios_secret_provider';
    expect(() =>
      resolveUpstreamConfig({ PROVIDER: secretLikeProvider }),
    ).toThrow(UpstreamConfigError);

    try {
      resolveUpstreamConfig({ PROVIDER: secretLikeProvider });
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamConfigError);
      expect((err as Error).message).not.toContain(secretLikeProvider);
    }
  });

  it('rejects missing or placeholder DEMETER_API_KEY without leaking value', () => {
    expect(() =>
      resolveUpstreamConfig({
        PROVIDER: 'demeter',
        DEMETER_BLOCKFROST_URL: 'https://cardano-preprod.blockfrost-m1.demeter.run',
        DEMETER_API_KEY: 'your_demeter_api_key_here',
      }),
    ).toThrow(UpstreamConfigError);

    expect(() =>
      resolveUpstreamConfig({
        PROVIDER: 'demeter',
        DEMETER_BLOCKFROST_URL: 'https://cardano-preprod.blockfrost-m1.demeter.run',
        DEMETER_API_KEY: '   ',
      }),
    ).toThrow(UpstreamConfigError);
  });

  it('rejects non-preprod URLs for demeter and blockfrost without leaking secret', () => {
    const fakeKey = 'fake_demeter_secret_xyz';
    for (const badUrl of [
      'https://cardano-mainnet.blockfrost-m1.demeter.run',
      'https://cardano-preview.blockfrost-m1.demeter.run',
      'https://cardano-sanchonet.blockfrost-m1.demeter.run',
      'https://example.com/api/v0',
      'not-a-url',
    ]) {
      try {
        resolveUpstreamConfig({
          PROVIDER: 'demeter',
          DEMETER_BLOCKFROST_URL: badUrl,
          DEMETER_API_KEY: fakeKey,
        });
        expect.unreachable(`Expected rejection for ${badUrl}`);
      } catch (err) {
        expect(err).toBeInstanceOf(UpstreamConfigError);
        expect((err as Error).message).not.toContain(fakeKey);
        expect((err as Error).message).not.toContain(badUrl);
      }
    }

    const fakeProjectId = 'preprodSec777';
    try {
      resolveUpstreamConfig({
        PROVIDER: 'blockfrost',
        BLOCKFROST_URL: 'https://cardano-mainnet.blockfrost.io/api/v0',
        BLOCKFROST_PROJECT_ID: fakeProjectId,
      });
      expect.unreachable('Expected rejection for mainnet blockfrost URL');
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamConfigError);
      expect((err as Error).message).not.toContain(fakeProjectId);
    }
  });

  it('rejects missing or non-preprod BLOCKFROST_PROJECT_ID without leaking value', () => {
    const mainnetId = 'mainnetSecretId123456789';
    for (const badId of ['', '   ', mainnetId, 'previewSecretId123']) {
      try {
        resolveUpstreamConfig({
          PROVIDER: 'blockfrost',
          BLOCKFROST_PROJECT_ID: badId,
        });
        expect.unreachable('Expected rejection for invalid BLOCKFROST_PROJECT_ID');
      } catch (err) {
        expect(err).toBeInstanceOf(UpstreamConfigError);
        if (badId.trim()) {
          expect((err as Error).message).not.toContain(badId);
        }
      }
    }
  });
});
