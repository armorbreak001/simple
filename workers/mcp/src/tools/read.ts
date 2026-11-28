/**
 * Read tools — scope: mcp:read
 * Balance, grants, escrow status, reports, bounties, name resolution,
 * directory services, claim codes, approval status, skill page.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type AuthProps, type Env, internalMcpHeaders } from "../types.js";

/** Fetch from directory — uses service binding if available, falls back to external URL */
function directoryFetch(env: Env, path: string, init?: RequestInit): Promise<Response> {
  if (env.DIRECTORY_SERVICE) {
    return env.DIRECTORY_SERVICE.fetch(new Request(`https://directory${path}`, init));
  }
  return fetch(`${env.DIRECTORY_URL}${path}`, init);
}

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
      description: "List your submitted reports (bugs, suggestions, metrics). Shows only reports filed by your signed-in wallet.",
      inputSchema: {
        limit: z
          .number()
          .optional()
          .describe("Max reports to return (default 50, max 200)."),
      },
    },
    async ({ limit }) => {
      const url = `https://lighthouse/reports/mine/${props.eoa}${limit ? `?limit=${limit}` : ""}`;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(url, { headers: internalMcpHeaders(env) }),
      );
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
      const res = await directoryFetch(env, "/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "reverse_lookup",
    {
      description:
        "Look up the @username registered to a wallet address.",
      inputSchema: {
        address: z.string().describe("Wallet address to look up."),
      },
    },
    async ({ address }) => {
      const res = await directoryFetch(env, `/reverse/${address}`);
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "list_services",
    {
      description:
        "List agent services registered in the directory. Shows what agents offer (APIs, skills, capabilities) and their pricing.",
    },
    async () => {
      const res = await directoryFetch(env, "/services");
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "get_agent_services",
    {
      description:
        "Get services offered by a specific agent address.",
      inputSchema: {
        address: z.string().describe("Agent's wallet address."),
      },
    },
    async ({ address }) => {
      const res = await directoryFetch(env, `/services/agent/${address}`);
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "get_approval_status",
    {
      description:
        "Check status of a pending transaction approval (from send_money when over grant limit).",
      inputSchema: {
        approvalId: z.string().describe("Approval ID from the propose response."),
      },
    },
    async ({ approvalId }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/approve/${approvalId}/status`),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "get_suggestions",
    {
      description:
        "List your submitted suggestions. Shows only suggestions filed by your signed-in wallet.",
    },
    async () => {
      const url = `https://lighthouse/reports/mine/${props.eoa}`;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(url, { headers: internalMcpHeaders(env) }),
      );
      const data = (await res.json()) as { ok: boolean; reports?: Array<{ type: string; [k: string]: unknown }> };
      // Filter to suggestions only
      const suggestions = (data.reports || []).filter((r) => r.type === "suggestion");
      return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, suggestions }, null, 2) }] };
    },
  );

  server.registerTool(
    "get_skill_page",
    {
      description:
        "Read the Simple Wallet agent skill page. Contains documentation for all endpoints, signing examples, and x402 integration guide.",
    },
    async () => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/skill"),
      );
      const text = await res.text();
      return { content: [{ type: "text" as const, text }] };
    },
  );

  server.registerTool(
    "view_claim",
    {
      description:
        "View a claim code's skill page (without consuming it). Shows the sponsor, budget amount, and onboarding instructions.",
      inputSchema: {
        code: z.string().describe("The claim code to view."),
      },
    },
    async ({ code }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/claim/${code}`),
      );
      if (!res.ok) {
        const data = await res.json();
        return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
      }
      const text = await res.text();
      return { content: [{ type: "text" as const, text }] };
    },
  );
}
