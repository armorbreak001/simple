/**
 * Signed fetch wrapper for relay requests.
 *
 * Attaches X-Simple-Address, X-Simple-Timestamp, and X-Simple-Signature
 * headers to relay requests when the wallet is unlocked.
 *
 * The signature is a secp256k1 personal_sign over:
 *   "simple:{timestamp}:{pathname}:{bodyHash}"
 * where bodyHash is SHA-256 hex of the request body (or "empty" for no body).
 *
 * The relay recovers the signer address from the signature and verifies
 * it matches the declared X-Simple-Address.
 */
import { type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export interface SignedFetchConfig {
  address: string;
  /** Signs a message string using EIP-191 personal_sign. */
  sign: (message: string) => Promise<Hex>;
}

let config: SignedFetchConfig | null = null;

export function setSignedFetchConfig(cfg: SignedFetchConfig | null): void {
  config = cfg;
}

/**
 * Build a SignedFetchConfig from a private key.
 * The key is captured in a closure — only the sign function is exposed.
 */
export function buildSignedFetchConfig(
  evmPrivateKey: Hex,
  address: string,
): SignedFetchConfig {
  const account = privateKeyToAccount(evmPrivateKey);
  return {
    address,
    sign: (message: string) => account.signMessage({ message }),
  };
}

/**
 * Compute the canonical message that both client and relay use.
 * Format: "simple:{timestamp}:{pathname}:{bodyHash}"
 */
async function buildSignatureMessage(
  timestamp: string,
  url: string,
  body: string | null | undefined,
): Promise<string> {
  const pathname = new URL(url).pathname;
  let bodyHash = "empty";
  if (body) {
    const encoded = new TextEncoder().encode(body);
    const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
    bodyHash = Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return `simple:${timestamp}:${pathname}:${bodyHash}`;
}

/**
 * Create a fetch wrapper that attaches auth headers to relay requests.
 * Falls back to plain fetch when the wallet is locked (config is null).
 *
 * @param baseFetch - The underlying fetch to call. Pass `globalThis.fetch`
 *   BEFORE patching to avoid infinite recursion if the caller replaces
 *   globalThis.fetch with the returned wrapper.
 */
export function createSignedFetch(relayUrl: string, baseFetch?: typeof fetch): typeof fetch {
  const doFetch = baseFetch ?? fetch;
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;

    // Only sign requests to our relay
    if (!url.startsWith(relayUrl) || !config) {
      return doFetch(input, init);
    }

    const timestamp = Date.now().toString();
    const bodyStr = typeof init?.body === "string" ? init.body : null;
    const message = await buildSignatureMessage(timestamp, url, bodyStr);
    const signature = await config.sign(message);

    const headers = new Headers(init?.headers);
    headers.set("X-Simple-Address", config.address);
    headers.set("X-Simple-Timestamp", timestamp);
    headers.set("X-Simple-Signature", signature);

    return doFetch(input, { ...init, headers });
  };
}
