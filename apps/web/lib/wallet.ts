"use client";

let initialized = false;

/**
 * Load only the wallet modules the demo supports: Varial (formerly Freighter), xBull,
 * Lobstr, Albedo, Hana and Rabet. This keeps the browser bundle small.
 */
async function loadKit() {
  const [sdk, types, varial, xbull, lobstr, albedo, hana, rabet] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit/sdk"),
    import("@creit.tech/stellar-wallets-kit/types"),
    import("@creit.tech/stellar-wallets-kit/modules/varial"),
    import("@creit.tech/stellar-wallets-kit/modules/xbull"),
    import("@creit.tech/stellar-wallets-kit/modules/lobstr"),
    import("@creit.tech/stellar-wallets-kit/modules/albedo"),
    import("@creit.tech/stellar-wallets-kit/modules/hana"),
    import("@creit.tech/stellar-wallets-kit/modules/rabet"),
  ]);
  const { StellarWalletsKit } = sdk;
  const { Networks } = types;
  if (!initialized) {
    StellarWalletsKit.init({
      modules: [
        new varial.VarialModule(),
        new xbull.xBullModule(),
        new lobstr.LobstrModule(),
        new albedo.AlbedoModule(),
        new hana.HanaModule(),
        new rabet.RabetModule(),
      ],
      network: Networks.TESTNET,
    });
    initialized = true;
  }
  return { StellarWalletsKit, network: Networks.TESTNET };
}

/** Open the wallet picker on testnet. */
export async function connectWallet(): Promise<string> {
  const { StellarWalletsKit } = await loadKit();
  const { address } = await StellarWalletsKit.authModal();
  if (!address) throw new Error("wallet returned no address");
  return address;
}

/** Ask the wallet to sign a prepared testnet transaction XDR. */
export async function signWithWallet(xdr: string, address: string): Promise<string> {
  const { StellarWalletsKit, network } = await loadKit();
  const { signedTxXdr } = await StellarWalletsKit.signTransaction(xdr, {
    networkPassphrase: network,
    address,
  });
  if (!signedTxXdr) throw new Error("wallet returned no signed transaction");
  return signedTxXdr;
}

export async function disconnectWallet(): Promise<void> {
  const { StellarWalletsKit } = await loadKit();
  await StellarWalletsKit.disconnect();
}
