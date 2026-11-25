/**
 * Account derivation: compute counterfactual smart account addresses
 * from an owner private key without deploying anything.
 *
 * Radius: SimpleAccount (custom EntryPoint, custom factory)
 * Base:   Kernel v3.1 (canonical EntryPoint v0.7)
 *
 * IMPORTANT: On Radius, the permissionless default factory (0x91E60e06...)
 * has NO CODE — it was never deployed. We must use the Radius factory
 * (0x7d8fB3E5...). Additionally, permissionless's local CREATE2
 * computation doesn't match this factory's actual derivation, so we
 * query factory.getAddress() on-chain and pass the result explicitly.
 */
import { createPublicClient, http, parseAbi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { entryPoint07Address } from "viem/account-abstraction";
import { toSimpleSmartAccount } from "permissionless/accounts";
import { toKernelSmartAccount } from "permissionless/accounts";
import { CHAINS } from "./chains";

const factoryAbi = parseAbi([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);

/**
 * Query the Radius SimpleAccount factory on-chain for the real SA address.
 * This is necessary because permissionless's local CREATE2 math doesn't
 * match the custom factory's implementation.
 */
async function getRadiusSaAddress(
  ownerAddress: Hex,
  client: ReturnType<typeof createPublicClient>,
): Promise<Hex> {
  const address = await client.readContract({
    address: CHAINS.radius.simpleAccountFactory,
    abi: factoryAbi,
    functionName: "getAddress",
    args: [ownerAddress, 0n],
  });
  return address as Hex;
}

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

  // Radius: query factory on-chain for the real SA address
  const radiusClient = createPublicClient({
    chain: CHAINS.radius.chain,
    transport: http(),
  });
  const radiusAddress = await getRadiusSaAddress(owner.address, radiusClient);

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
    radius: radiusAddress,
    base: baseAccount.address,
    eoa: owner.address,
  };
}

/**
 * Build a SimpleAccount instance for signing UserOps on Radius.
 * The caller must have the private key unlocked from the vault.
 *
 * Uses the custom Radius factory and passes the on-chain-derived address
 * explicitly to avoid permissionless's mismatched local CREATE2.
 */
export async function getRadiusAccount(evmPrivateKey: Hex) {
  const owner = privateKeyToAccount(evmPrivateKey);
  const client = createPublicClient({
    chain: CHAINS.radius.chain,
    transport: http(),
  });

  const realAddress = await getRadiusSaAddress(owner.address, client);

  return toSimpleSmartAccount({
    client,
    owner,
    entryPoint: { address: CHAINS.radius.entryPoint, version: "0.7" },
    factoryAddress: CHAINS.radius.simpleAccountFactory,
    address: realAddress,
  });
}
