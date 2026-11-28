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
}
