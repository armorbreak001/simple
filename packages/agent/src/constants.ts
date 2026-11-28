/**
 * Network constants for the Simple agent SDK.
 * All addresses are on Radius (chain ID 723487).
 */
import type { Hex } from "viem";

export const CHAIN_ID = 723487;
export const RADIUS_RPC = "https://rpc.radiustech.xyz";
export const RELAY_URL = "https://simple-relay.brale-net.workers.dev/rpc/radius";
export const LIGHTHOUSE_URL = "https://simple-lighthouse.brale-net.workers.dev";
export const DIRECTORY_URL = "https://simple-directory.brale-net.workers.dev";

export const SBC: Hex = "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb";
export const ENTRY_POINT: Hex = "0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F";
export const FACTORY: Hex = "0x7d8fB3E53d345601a02C3214e314f28668510b03";

/** Gas ceilings — always set these to avoid AA95 on new accounts */
export const GAS_CEILINGS = {
  preVerificationGas: 25_000n,
  verificationGasLimit: 240_000n,
  callGasLimit: 150_000n,
  paymasterVerificationGasLimit: 60_000n,
  paymasterPostOpGasLimit: 30_000n,
} as const;

/** Radius chain definition for viem */
export const RADIUS_CHAIN = {
  id: CHAIN_ID,
  name: "Radius",
  nativeCurrency: { name: "RUSD", symbol: "RUSD", decimals: 18 },
  rpcUrls: { default: { http: [RADIUS_RPC] } },
} as const;
