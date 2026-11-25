/**
 * Account derivation: compute counterfactual smart account addresses
 * from an owner private key without deploying anything.
 *
 * Radius: SimpleAccount (custom EntryPoint)
 * Base:   Kernel v3.1 (canonical EntryPoint v0.7)
 */
import { createPublicClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { entryPoint07Address } from "viem/account-abstraction";
import { toSimpleSmartAccount } from "permissionless/accounts";
import { toKernelSmartAccount } from "permissionless/accounts";
import { CHAINS } from "./chains";

export interface WalletAddresses {
  /** Radius SimpleAccount counterfactual */
  radius: Hex;
  /** Base Kernel v3.1 counterfactual */
  base: Hex;
  /** Owner EOA (used as fallback display) */
  eoa: Hex;
}

/**
 * Derive all chain addresses from keys.
 * This is read-only — no deployment transactions are sent.
 *
 * @param evmPrivateKey - secp256k1 key for EVM chains (Radius + Base)
 */
export async function deriveAddresses(
  evmPrivateKey: Hex,
): Promise<WalletAddresses> {
  const owner = privateKeyToAccount(evmPrivateKey);

  // Radius: SimpleAccount
  const radiusClient = createPublicClient({
    chain: CHAINS.radius.chain,
    transport: http(),
  });
  const radiusAccount = await toSimpleSmartAccount({
    client: radiusClient,
    owner,
    entryPoint: { address: CHAINS.radius.entryPoint, version: "0.7" },
    factoryAddress: CHAINS.radius.simpleAccountFactory,
  });

  // Base: Kernel v3.1
  const baseClient = createPublicClient({
    chain: CHAINS.base.chain,
    transport: http("https://mainnet.base.org"),
  });
  const baseAccount = await toKernelSmartAccount({
    client: baseClient,
    version: "0.3.1",
    owners: [owner],
    entryPoint: { address: entryPoint07Address, version: "0.7" },
  });

  return {
    radius: radiusAccount.address,
    base: baseAccount.address,
    eoa: owner.address,
  };
}

/**
 * Build a SimpleAccount instance for signing UserOps on Radius.
 * The caller must have the private key unlocked from the vault.
 */
export async function getRadiusAccount(evmPrivateKey: Hex) {
  const owner = privateKeyToAccount(evmPrivateKey);
  const client = createPublicClient({
    chain: CHAINS.radius.chain,
    transport: http(),
  });
  return toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: CHAINS.radius.entryPoint, version: "0.7" },
    factoryAddress: CHAINS.radius.simpleAccountFactory,
  });
}
