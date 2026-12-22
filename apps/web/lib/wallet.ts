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

/** Fail closed when a wallet that reports its network is not on Test Net. */
async function assertTestnet(kit: typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit, network: string) {
  try {
    const current = await kit.getNetwork?.();
    if (current?.networkPassphrase && current.networkPassphrase !== network) {
      throw new Error("Your wallet is on Main Net. Open the wallet, switch to Test Net, then try again.");
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("Test Net")) throw err;
    // A wallet that cannot report its network still signs with the testnet passphrase.
  }
}

/** Open the wallet picker on testnet. */
export async function connectWallet(): Promise<string> {
  const { StellarWalletsKit, network } = await loadKit();
  const { address } = await StellarWalletsKit.authModal();
  if (!address) throw new Error("wallet returned no address");
  try {
    await assertTestnet(StellarWalletsKit, network);
  } catch (err) {
    await StellarWalletsKit.disconnect().catch(() => {});
    throw err;
  }
  return address;
}

/** Ask the wallet to sign a prepared testnet transaction XDR. */
export async function signWithWallet(xdr: string, address: string): Promise<string> {
  const { StellarWalletsKit, network } = await loadKit();
  await assertTestnet(StellarWalletsKit, network);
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
