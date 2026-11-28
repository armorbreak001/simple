/**
 * UserOp receipt polling with 200ms intervals.
 */

export interface ReceiptResult {
  success: boolean;
  txHash?: string;
  /** True when the poll loop exhausted its timeout without getting any receipt. */
  timedOut?: boolean;
}

/**
 * Poll for a UserOp receipt.
 *
 * @param fetchFn - fetch function (use createSignedFetch for relay)
 * @param relayUrl - the relay RPC URL
 * @param userOpHash - the hash to poll
 * @param timeoutMs - max time to wait (default 15000ms)
 * @param intervalMs - polling interval (default 200ms)
 */
export async function waitForReceipt(
  fetchFn: typeof fetch,
  relayUrl: string,
  userOpHash: string,
  timeoutMs: number = 15_000,
  intervalMs: number = 200,
): Promise<ReceiptResult> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const res = await fetchFn(relayUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_getUserOperationReceipt",
          params: [userOpHash],
        }),
      });

      const data = (await res.json()) as {
        result?: { success: boolean; receipt: { transactionHash: string } } | null;
      };

      if (data.result) {
        return {
          success: data.result.success,
          txHash: data.result.receipt?.transactionHash,
        };
      }
    } catch {
      // Network hiccup — keep polling
    }

    await new Promise((r) => setTimeout(r, intervalMs));
  }

  return { success: false, timedOut: true };
}
