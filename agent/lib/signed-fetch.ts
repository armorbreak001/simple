/**
 * Signed relay fetch for agents.
 *
 * The Simple relay requires HMAC auth headers on every request:
 *   X-Simple-Address   — the agent's SimpleAccount address
 *   X-Simple-Timestamp — millisecond epoch
 *   X-Simple-Signature — EIP-191 personal_sign over the canonical message
 *
 * Message format: "simple:{timestamp}:{pathname}:{bodyHash}"
 * where bodyHash is SHA-256 hex of the body, or "empty" for no body.
 *
 * This is a standalone version for agents (explicit key + address params).
 * The extension uses @simple/core's createSignedFetch which reads from
 * a module-level config singleton — unsuitable for multi-agent use.
 *
 * Uses crypto.subtle for portability (Node 18+, Cloudflare Workers, Deno).
 */
import { type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Create a fetch wrapper that signs relay requests with the agent's key.
 * Non-relay URLs pass through unsigned.
 */
export function createSignedRelayFetch(
  relayUrl: string,
  privateKey: Hex,
  saAddress: Hex,
): typeof fetch {
  const account = privateKeyToAccount(privateKey);

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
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
    headers.set("X-Simple-Address", saAddress);
    headers.set("X-Simple-Timestamp", timestamp);
    headers.set("X-Simple-Signature", signature);

    return fetch(input, { ...init, headers });
  };
}
