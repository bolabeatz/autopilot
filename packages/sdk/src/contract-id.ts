import { createHash } from "node:crypto";
import { StrKey } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "./addresses.js";

const ENVELOPE_TYPE_CONTRACT_ID = 8;
const CONTRACT_ID_PREIMAGE_FROM_ADDRESS = 0;
const SC_ADDRESS_TYPE_CONTRACT = 1;

/**
 * Derive the contract address that a contract deploys with a 32-byte salt (CAP-0023).
 * Preimage: SHA256(type || networkId || FROM_ADDRESS || CONTRACT deployer || salt).
 */
export function contractIdFromAddressSalt(
  deployer: string,
  salt: Uint8Array,
  networkPassphrase: string = TESTNET_PASSPHRASE,
): string {
  if (!/^C[A-Z2-7]{55}$/.test(deployer)) throw new Error("deployer must be a contract address (C...)");
  if (salt.length !== 32) throw new Error("salt must be 32 bytes");
  const networkId = createHash("sha256").update(networkPassphrase).digest();
  const preimage = Buffer.concat([
    Buffer.from([0, 0, 0, ENVELOPE_TYPE_CONTRACT_ID]),
    networkId,
    Buffer.from([0, 0, 0, CONTRACT_ID_PREIMAGE_FROM_ADDRESS]),
    Buffer.from([0, 0, 0, SC_ADDRESS_TYPE_CONTRACT]),
    Buffer.from(StrKey.decodeContract(deployer)),
    Buffer.from(salt),
  ]);
  return StrKey.encodeContract(createHash("sha256").update(preimage).digest());
}

/**
 * Vault address the factory deploys for a given salt counter value.
 * The factory uses a 32-byte big-endian u64 salt that starts at NextSalt = 0.
 */
export function factoryVaultId(
  factory: string,
  salt: number | bigint,
  networkPassphrase: string = TESTNET_PASSPHRASE,
): string {
  const value = BigInt(salt);
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) throw new Error("salt is out of range for u64");
  const bytes = Buffer.alloc(32);
  bytes.writeBigUInt64BE(value, 24);
  return contractIdFromAddressSalt(factory, bytes, networkPassphrase);
}
