/**
 * Read tools — scope: mcp:read
 * Balance, grants, escrow status, reports, bounties, name resolution.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AuthProps, Env } from "../types.js";

export function registerReadTools(
  server: McpServer,
  props: AuthProps,
  env: Env,
) {
  server.registerTool(
    "check_balance",
    {
      description:
        "Check wallet balance. Returns EOA and smart account balances in dollars.",
      inputSchema: {
        address: z
          .string()
          .optional()
          .describe("Wallet address to check. Defaults to the connected wallet."),
      },
    },
    async ({ address }) => {
      const addr = address || props.eoa;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/balance/${addr}`),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "get_grant_status",
    {
      description:
        "Check spending grant status — remaining amount, expiry, and allowed recipients.",
      inputSchema: {
        sponsor: z
          .string()
          .optional()
          .describe("Sponsor address. Defaults to the connected wallet."),
        agent: z.string().describe("Agent EOA address to check grant for."),
      },
    },
    async ({ sponsor, agent }) => {
      const sp = sponsor || props.walletAddress;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/grants/${sp}/${agent}`),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "get_escrow_status",
    {
      description:
        "Check sponsor escrow — remaining budget, number of agents funded.",
      inputSchema: {
        sponsor: z
          .string()
          .optional()
          .describe("Sponsor address. Defaults to the connected wallet."),
      },
    },
    async ({ sponsor }) => {
      const sp = sponsor || props.walletAddress;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/escrow/${sp}`),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "list_reports",
    {
      description: "List submitted agent reports (bugs, suggestions, metrics).",
      inputSchema: {
        type: z
          .enum(["error", "suggestion", "metric"])
          .optional()
          .describe("Filter by report type."),
      },
    },
    async ({ type }) => {
      const url = type
        ? `https://lighthouse/reports?type=${type}`
        : "https://lighthouse/reports";
      const res = await env.LIGHTHOUSE_SERVICE.fetch(new Request(url));
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "list_bounties",
    {
      description: "View available bounty categories and their dollar rewards.",
    },
    async () => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/bounties"),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "resolve_name",
    {
      description:
        "Resolve an @username to a wallet address. Strips leading @ and defaults to @simple domain.",
      inputSchema: {
        name: z.string().describe('Username to resolve, e.g. "alice" or "@alice"'),
      },
    },
    async ({ name }) => {
      const res = await fetch(`${env.DIRECTORY_URL}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );
}
