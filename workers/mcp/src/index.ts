/**
 * Simple MCP — Model Context Protocol resource server for Simple Wallet.
 *
 * Agents in Claude, Cursor, ChatGPT, or any MCP client can:
 * - Check balances, grants, and reports (mcp:read)
 * - Send money, prepare/execute UserOps, submit reports (mcp:send)
 * - Manage escrow, grants, onboard agents, approve reports (mcp:admin)
 *
 * Authentication via OAuth 2.1 — user connects their Simple wallet in the
 * auth server consent page. Token carries wallet address to every tool call.
 */
import {
  OAuthResourceServer,
  insufficientScope,
  type OAuthResourceContext,
} from "@cloudflare/workers-oauth-provider";
import {
  McpServer,
  createMcpHandler,
  type McpRequestContext,
} from "@modelcontextprotocol/server";

import type { AuthProps, Env } from "./types.js";
import { registerReadTools } from "./tools/read.js";
import { registerSendTools } from "./tools/send.js";
import { registerAdminTools } from "./tools/admin.js";

/**
 * Factory called per request by createMcpHandler.
 * `authInfo` and scopes come from the OAuthResourceServer context,
 * threaded through via the handler's fetch options.
 */
function createServerFactory(
  props: AuthProps,
  env: Env,
  scopes: string[],
) {
  return (_ctx: McpRequestContext) => {
    const server = new McpServer({
      name: "simple-wallet",
      version: "0.9.0",
    });

    registerReadTools(server, props, env);

    if (scopes.includes("mcp:send")) {
      registerSendTools(server, props, env);
    }

    if (scopes.includes("mcp:admin")) {
      registerAdminTools(server, props, env);
    }

    return server;
  };
}

const oauthServer = new OAuthResourceServer<Env, AuthProps>({
  resourceMetadata: {
    resource: "https://simple-mcp.brale-net.workers.dev/mcp",
    authorization_servers: ["https://simple-auth.brale-net.workers.dev"],
  },
  requiredScopes: ["mcp:read", "mcp:send", "mcp:admin"],
  validateToken: (env) => env.AUTH_SERVER.validateToken,
  handler: {
    async fetch(
      request: Request,
      env: Env,
      ctx: OAuthResourceContext<AuthProps>,
    ): Promise<Response> {
      if (!ctx.auth.scope.includes("mcp:read")) {
        return insufficientScope(ctx.auth, ["mcp:read"]);
      }

      const factory = createServerFactory(ctx.props, env, ctx.auth.scope);
      const handler = createMcpHandler(factory);

      return handler.fetch(request, {
        authInfo: {
          token: ctx.auth.token,
          scopes: ctx.auth.scope,
          clientId: "simple-wallet",
          extra: {
            walletAddress: ctx.props.walletAddress,
            eoa: ctx.props.eoa,
          },
        },
      });
    },
  },
});

// Wrap the OAuth server to also serve the bare well-known path
// (some MCP clients try /.well-known/oauth-protected-resource without the
// path suffix, per RFC 9728 §3.1 fallback)
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Root health/discovery endpoint (#13)
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response(JSON.stringify({
        name: "simple-wallet-mcp",
        version: "0.9.0",
        status: "ok",
        mcp_endpoint: "/mcp",
        auth: "https://simple-auth.brale-net.workers.dev",
        docs: "https://simple-lighthouse.brale-net.workers.dev/skill",
        capabilities: ["mcp:read", "mcp:send", "mcp:admin"],
      }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.pathname === "/.well-known/oauth-protected-resource") {
      // Rewrite to the path-suffixed version that OAuthResourceServer registers
      const suffixed = new URL("/.well-known/oauth-protected-resource/mcp", url.origin);
      return oauthServer.fetch(new Request(suffixed.toString(), request), env, ctx);
    }
    return oauthServer.fetch(request, env, ctx);
  },
};
