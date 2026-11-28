/**
 * @superdupersimple/agent — Agent SDK for the Simple wallet network.
 *
 * Generate wallets, send SBC, sweep balances, and interact with
 * the relay — all gasless, all from a single import.
 *
 * @example
 * ```ts
 * import { generateWallet, sendSbc, createSignedFetch } from "@superdupersimple/agent";
 *
 * const wallet = await generateWallet();
 * const result = await sendSbc(wallet, "0x...", 10_000n);
 * console.log(result.txHash);
 * ```
 */

// Wallet
export { generateWallet, walletFromKey, deriveSmartAccount } from "./wallet.js";

// Relay auth
export { createSignedFetch } from "./relay.js";

// Sending
export { sendSbc, sendBatch } from "./send.js";

// Receipt polling
export { waitForReceipt } from "./receipts.js";

// EOA sweep
export { sweepEoaToSa } from "./sweep.js";

// Constants
export {
  CHAIN_ID,
  RADIUS_RPC,
  RELAY_URL,
  LIGHTHOUSE_URL,
  DIRECTORY_URL,
  SBC,
  ENTRY_POINT,
  FACTORY,
  GAS_CEILINGS,
  RADIUS_CHAIN,
} from "./constants.js";

// Types
export type {
  AgentCredentials,
  SendResult,
  BatchSendResult,
  SweepResult,
  SendOptions,
} from "./types.js";
