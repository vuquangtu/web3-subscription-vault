import { MeshWallet, IFetcher, ISubmitter, deserializeAddress } from '@meshsdk/core';

export interface DerivedWalletInfo {
  accountIndex: 0 | 1 | 2;
  role: 'Provider' | 'Subscriber 1' | 'Subscriber 2';
  address: string;
  paymentKeyHash: string;
  stakeKeyHash: string;
  wallet: MeshWallet;
}

const ROLES: Record<0 | 1 | 2, 'Provider' | 'Subscriber 1' | 'Subscriber 2'> = {
  0: 'Provider',
  1: 'Subscriber 1',
  2: 'Subscriber 2',
};

export async function loadWalletByAccount(
  mnemonic: string,
  accountIndex: 0 | 1 | 2,
  provider?: IFetcher & ISubmitter,
): Promise<DerivedWalletInfo> {
  const words = mnemonic.trim().split(/\s+/);
  if (words.length !== 12 && words.length !== 15 && words.length !== 24) {
    throw new Error(`Invalid mnemonic word count: ${words.length}`);
  }

  const wallet = new MeshWallet({
    networkId: 0,
    accountIndex,
    fetcher: provider,
    submitter: provider,
    key: {
      type: 'mnemonic',
      words,
    },
  });

  const address = await wallet.getChangeAddress();
  const decoded = deserializeAddress(address);
  return {
    accountIndex,
    role: ROLES[accountIndex],
    address,
    paymentKeyHash: decoded.pubKeyHash,
    stakeKeyHash: decoded.stakeCredentialHash,
    wallet,
  };
}
