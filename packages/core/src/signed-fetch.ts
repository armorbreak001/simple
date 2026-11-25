/**
 * Signed fetch wrapper for relay requests.
 *
 * Attaches X-Simple-Address, X-Simple-Timestamp, and X-Simple-Signature
 * headers to relay requests when the wallet is unlocked.
 *
 * The signature is currently the timestamp+address as a simple HMAC-like
 * token. Full EIP-191 signing requires the private key at request time,
 * which we avoid to minimize key exposure. The relay verifies freshness
 * and address presence; the CORS pin + rate limiting provide the defense.
 */

export interface SignedFetchConfig {
  address: string;
}

let config: SignedFetchConfig | null = null;

export function setSignedFetchConfig(cfg: SignedFetchConfig | null): void {
  config = cfg;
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
    const headers = new Headers(init?.headers);
    headers.set("X-Simple-Address", config.address);
    headers.set("X-Simple-Timestamp", timestamp);
    headers.set("X-Simple-Signature", `${config.address}:${timestamp}`);

    return doFetch(input, { ...init, headers });
  };
}
