/**
 * Signed relay fetch for agents.
 *
 * The Simple relay requires 3 auth headers on every request:
 *   X-Simple-Address   — the agent's EOA (signer) address
 *   X-Simple-Timestamp — millisecond epoch
 *   X-Simple-Signature — EIP-191 personal_sign over the canonical message
 *
 * Message: "simple:{timestamp}:{pathname}:{bodyHash}"
 * bodyHash = SHA-256 hex of body, or "empty" for no body.
 *
 * The relay recovers the signer from the signature and verifies it matches
 * X-Simple-Address. This MUST be the EOA (the address derived from the
 * private key), not the SA (Smart Account). The SA is a different address
 * derived via the factory, so ecrecover would not match it.
 *
 * Uses crypto.subtle for portability (Node 18+, Workers, Deno, browsers).
 */
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Create a fetch wrapper that signs relay requests with the agent's key.
 * Non-relay URLs pass through unsigned.
 *
 * @param relayUrl - Base URL of the relay (requests matching this prefix get signed)
 * @param privateKey - Agent's private key (signs the message)
 * @param eoaAddress - Agent's EOA address (the signer address, NOT the SA)
 */
export function createSignedFetch(
  relayUrl: string,
  privateKey: Hex,
  eoaAddress: Hex,
): typeof fetch {
  const account = privateKeyToAccount(privateKey);

  return async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;

    if (!url.startsWith(relayUrl)) {
      return fetch(input, init);
    }

    const timestamp = Date.now().toString();
    const pathname = new URL(url).pathname;
    const bodyStr = typeof init?.body === "string" ? init.body : null;

    let bodyHash = "empty";
    if (bodyStr) {
      const encoded = new TextEncoder().encode(bodyStr);
      const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
      bodyHash = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }

    const message = `simple:${timestamp}:${pathname}:${bodyHash}`;
    const signature = await account.signMessage({ message });

    const headers = new Headers(init?.headers);
    headers.set("X-Simple-Address", eoaAddress);
    headers.set("X-Simple-Timestamp", timestamp);
    headers.set("X-Simple-Signature", signature);

    return fetch(input, { ...init, headers });
  };
}
