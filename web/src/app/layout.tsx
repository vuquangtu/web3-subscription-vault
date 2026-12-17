import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Web3 Subscription Vault | CIP-68 Preprod dApp',
  description:
    'Cardano Preprod recurring pull-payment subscription vault with dynamic CIP-68 membership NFTs and Withdraw-Zero Batch Collect.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
