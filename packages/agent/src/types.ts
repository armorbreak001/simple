/**
 * Shared types for the Simple agent SDK.
 */
import type { Hex } from "viem";

/** Credentials for an agent wallet — returned by generateWallet() */
export interface AgentCredentials {
  privateKey: Hex;
  eoa: Hex;
  smartAccount: Hex;
  chain: { id: number; rpc: string };
  relay: string;
  sbc: Hex;
  entryPoint: Hex;
  factory: Hex;
  directory: string;
  lighthouse: string;
}

/** Result of a send operation */
export interface SendResult {
  userOpHash: Hex;
  txHash?: string;
  confirmed: boolean;
  /** True when the UserOp was submitted but the receipt poll timed out.
   *  The tx is likely still pending — callers MUST NOT retry. */
  pending?: boolean;
}

/** Result of a batch send */
export interface BatchSendResult {
  results: { to: Hex; ok: boolean; userOpHash?: Hex; txHash?: string; error?: string }[];
  succeeded: number;
  failed: number;
}

/** Result of an EOA→SA sweep (EIP-3009 transferWithAuthorization) */
export interface SweepResult {
  userOpHash: Hex;
  txHash?: string;
  amount: bigint;
  confirmed: boolean;
}

/** Options for sending SBC */
export interface SendOptions {
  to: string;
  amount: string;
}
