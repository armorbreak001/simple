import type { AuthorizationServerBinding } from "@cloudflare/workers-oauth-provider";

export interface AuthProps {
  walletAddress: string;
  eoa: string;
}

export interface Env {
  AUTH_SERVER: AuthorizationServerBinding<AuthProps>;
  AUTH_SERVER_URL: string;
  MCP_SERVER_URL: string;
  LIGHTHOUSE_URL: string;
  DIRECTORY_URL: string;
  LIGHTHOUSE_SERVICE: Fetcher;
  DIRECTORY_SERVICE?: Fetcher;
  MCP_INTERNAL_SECRET?: string; // shared secret for authenticated internal calls to lighthouse (#48)
}

/**
 * Build headers for authenticated internal MCP→lighthouse calls.
 * Includes the shared secret so the lighthouse can distinguish real
 * service-binding calls from forged public requests. (#48)
 */
export function internalMcpHeaders(env: Env, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { "X-Internal-MCP": "1" };
  if (env.MCP_INTERNAL_SECRET) {
    headers["X-MCP-Secret"] = env.MCP_INTERNAL_SECRET;
  }
  return extra ? { ...headers, ...extra } : headers;
}
