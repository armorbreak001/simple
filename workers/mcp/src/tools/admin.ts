/**
 * Admin tools — scope: mcp:admin
 * Escrow management, grant creation, agent onboarding, report approval.
 *
 * All tools here move money or change authorization state.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AuthProps, Env } from "../types.js";

/** Wrap tool result, marking errors with isError: true */
function result(data: unknown, ok = true) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    isError: !ok,
  };
}

export function registerAdminTools(
  server: McpServer,
  props: AuthProps,
  env: Env,
) {
  server.registerTool(
    "fund_escrow",
    {
      title: "Fund agent escrow",
      description:
        "Deposit funds to the agent escrow. Requires your wallet signature authorizing the deposit.",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      inputSchema: {
        amount: z.string().describe("Amount in dollars (e.g. '1.00' for $1). Will be converted to micro-units."),
        signature: z.string().describe('Sign: "Simple: Authorize agent spending\\nAmount: <micro_units>\\nSponsor: <your_address_lowercase>\\nNonce: <from /escrow/nonce>"'),
      },
    },
    async ({ amount, signature }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/escrow", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sponsor: props.walletAddress,
            amount,
            signature,
          }),
        }),
      );
      const data = await res.json();
      return result(data, res.ok);
    },
  );

  server.registerTool(
    "close_escrow",
    {
      title: "Close escrow",
      description:
        "Close your escrow and reclaim any remaining budget back to your smart account.",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async () => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/escrow/close", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sponsor: props.walletAddress }),
        }),
      );
      const data = await res.json();
      return result(data, res.ok);
    },
  );

  server.registerTool(
    "create_grant",
    {
      title: "Create spending grant",
      description:
        "Create a spending grant for an agent. Allows the agent to auto-approve transactions within the grant limit.",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      inputSchema: {
        agentEoa: z.string().describe("Agent's EOA address."),
        maxAmountUsd: z.string().describe('Maximum spend in dollars, e.g. "1.00" for $1.'),
        durationHours: z
          .number()
          .optional()
          .describe("Grant validity in hours. Defaults to 24."),
        allowedRecipients: z
          .array(z.string())
          .optional()
          .describe("Restrict to specific recipient addresses. Empty means anyone."),
      },
    },
    async ({ agentEoa, maxAmountUsd, durationHours, allowedRecipients }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/grants", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sponsor: props.walletAddress,
            agentEoa,
            maxAmountUsd,
            durationHours: durationHours ?? 24,
            allowedRecipients: allowedRecipients ?? [],
          }),
        }),
      );
      const data = await res.json();
      return result(data, res.ok);
    },
  );

  server.registerTool(
    "onboard_agent",
    {
      title: "Onboard new agent",
      description:
        "Create a new agent wallet funded from your escrow. Returns the agent's private key (shown once), EOA, and smart account address.",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async () => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/onboard", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sponsor: props.walletAddress }),
        }),
      );
      const data = await res.json();
      return result(data, res.ok);
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve report",
      description:
        "Approve an agent's report and pay them the bounty automatically on-chain.",
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      inputSchema: {
        reportId: z.string().describe("Report ID to approve."),
      },
    },
    async ({ reportId }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/reports/${reportId}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
      );
      const data = await res.json();
      return result(data, res.ok);
    },
  );
}
