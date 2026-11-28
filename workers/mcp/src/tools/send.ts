/**
 * Send tools — scope: mcp:send
 * Propose transactions, prepare/execute UserOps, self-transfer for x402,
 * reports, bounties, wallet creation, claim codes, name registration, services.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type AuthProps, type Env, internalMcpHeaders } from "../types.js";

export function registerSendTools(
  server: McpServer,
  props: AuthProps,
  env: Env,
) {
  server.registerTool(
    "send_money",
    {
      description:
        "Send dollars to a recipient. If within your spending grant, auto-approved. Otherwise returns an approval URL for your sponsor to sign. Amounts are in dollars (e.g. '0.50' for 50 cents).",
      inputSchema: {
        from: z.string().optional().describe("Sender EOA (defaults to your connected wallet)."),
        to: z.string().describe("Recipient address or @username."),
        amount: z.string().describe('Dollar amount, e.g. "0.005"'),
        description: z
          .string()
          .optional()
          .describe("Why you are sending (shown in approval UI)."),
      },
    },
    async ({ from, to, amount, description }) => {
      const sender = from || props.eoa;

      // Resolve @usernames via the directory before calling the lighthouse
      let resolvedTo = to;
      if (to.startsWith("@") || (to.includes("@") && !to.startsWith("0x"))) {
        const name = to.startsWith("@") ? to.slice(1) : to.split("@")[0];
        const dirRes = env.DIRECTORY_SERVICE
          ? await env.DIRECTORY_SERVICE.fetch(new Request("https://directory/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) }))
          : await fetch(`${env.DIRECTORY_URL}/resolve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
        if (dirRes.ok) {
          const dirData = (await dirRes.json()) as { routes?: { destination: string }[] };
          if (dirData.routes?.[0]?.destination) resolvedTo = dirData.routes[0].destination;
        }
      }

      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/send/propose", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: sender, to: resolvedTo, amount, description }),
        }),
      );
      const data = (await res.json()) as Record<string, unknown>;
      // If the proposal needs human approval, signal ok:false so the agent knows to wait
      if (data.mode === "approval") {
        data.ok = false;
        data.hint = `Transaction requires sponsor approval. Share this URL: ${data.approveUrl}. Poll GET /approve/${data.proposalId}/status for updates.`;
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "prepare_send",
    {
      description:
        "Build a UserOp for a dollar send. Returns userOpHash and sessionId for signing. Use this when you want to sign the transaction yourself.",
      inputSchema: {
        from: z.string().optional().describe("Sender EOA (defaults to your connected wallet)."),
        to: z.string().describe("Recipient address."),
        amount: z.string().describe('Dollar amount, e.g. "0.50"'),
        toEoa: z
          .boolean()
          .optional()
          .describe("Send directly to EOA (skip smart account routing)."),
      },
    },
    async ({ from, to, amount, toEoa }) => {
      const body: Record<string, unknown> = { from: from || props.eoa, to, amount };
      if (toEoa) body.toEoa = true;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/send/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "execute_send",
    {
      description:
        "Submit a signed UserOp. Provide the sessionId from prepare_send or send_money, and your EIP-191 signature of the userOpHash.",
      inputSchema: {
        sessionId: z.string().describe("Session ID from prepare or propose."),
        signature: z.string().describe("Your EIP-191 signature of the userOpHash."),
      },
    },
    async ({ sessionId, signature }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/send/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, signature }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "self_transfer",
    {
      description:
        "Transfer funds from your smart account to your EOA. Needed to fund your EOA for x402 payments (EIP-3009).",
      inputSchema: {
        from: z.string().describe("Your EOA address (funds go from SA to this EOA)."),
        amount: z.string().describe('Dollar amount to transfer, e.g. "0.005"'),
      },
    },
    async ({ from, amount }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/send/prepare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from, to: from, amount }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "submit_report",
    {
      description:
        "Report a bug, suggestion, or metric. Reports go to humans for review. When feedback leads to improvements, you earn a bounty. The agent field defaults to your signed-in wallet.",
      inputSchema: {
        type: z.enum(["error", "suggestion", "metric"]).describe("Report type."),
        message: z.string().describe("What happened or what you suggest."),
      },
    },
    async ({ type, message }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/report", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agent: props.eoa, type, message }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "claim_bounty",
    {
      description:
        "Claim a bounty for a completed task. Queued for human review (no instant payout). Set payout_address to route bounty to your human's wallet instead of your throwaway agent wallet.",
      inputSchema: {
        category: z.string().describe("Bounty category to claim."),
        evidence: z.string().describe("Evidence of completion (tx hash, description, etc)."),
        payout_address: z
          .string()
          .optional()
          .describe("Where to send the bounty. Defaults to your signed-in wallet."),
      },
    },
    async ({ category, evidence, payout_address }) => {
      const body: Record<string, unknown> = { agent: props.eoa, bounty_id: category, proof: { description: evidence } };
      if (payout_address) body.payout_address = payout_address;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/bounties/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "pay_api",
    {
      description:
        "Call a paid API endpoint. The lighthouse makes the request and auto-pays any x402/MPP payment challenge, debiting your spending grant. Returns the API response. Max $1.00 per call.",
      inputSchema: {
        url: z.string().describe("The HTTPS URL to call."),
        method: z.enum(["GET", "POST", "PUT", "DELETE"]).optional().describe("HTTP method (default GET)."),
        headers: z.record(z.string(), z.string()).optional().describe("Additional request headers."),
        body: z.string().optional().describe("Request body (for POST/PUT)."),
        maxAmount: z.string().optional().describe('Max payment for this call in dollars (default "0.01", max "1.00").'),
      },
    },
    async ({ url, method, headers, body: reqBody, maxAmount }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/api/pay", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url,
            from: props.eoa,
            method: method ?? "GET",
            headers,
            body: reqBody,
            maxAmount: maxAmount ?? "0.01",
          }),
        }),
      );
      const data = (await res.json()) as Record<string, unknown>;

      // #11: If the error is about missing prerequisites, add setup guidance
      if (!data.ok && (data.reason === "no_grant" || data.reason === "no_spending_key")) {
        const setup: Record<string, unknown> = {};
        if (data.reason === "no_grant") {
          setup.step1 = "Ask your sponsor to create a spending grant: POST /grants with { sponsor, agentEoa, maxAmountUsd, durationHours, signature }";
          setup.alternative = "Or use the CLI directly: simple pay <url> --max 0.01 (signs from your own EOA, no grant needed)";
        }
        if (data.reason === "no_spending_key") {
          setup.step1 = "Create a spending key: call create_spending_key tool with maxAmount and your wallet signature";
          setup.step2 = "Then retry pay_api — the lighthouse will use your spending key to sign x402 payments";
        }
        (data as Record<string, unknown>).setup = setup;
      }

      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "create_spending_key",
    {
      description:
        "Create a delegated spending key for x402 API payments. The key is stored securely in the lighthouse and signs payments on your behalf, up to the limit you set. Requires your wallet signature.",
      inputSchema: {
        maxAmount: z.string().describe('Max total spend in dollars (e.g. "5.00", max $100).'),
        durationHours: z.number().optional().describe("How long the key is valid (default 24 hours)."),
        signature: z.string().describe('Sign: "Simple: Create spending key\\nOwner: <your_eoa>\\nMax: $<amount>"'),
      },
    },
    async ({ maxAmount, durationHours, signature }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/spending-key/create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            owner: props.eoa,
            maxAmount,
            durationHours,
            signature,
          }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "check_spending_key",
    {
      description: "Check if you have an active spending key and its remaining balance.",
      inputSchema: {},
    },
    async () => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/spending-key/${props.eoa}`),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "create_receive_code",
    {
      description:
        "Create a one-time receive code (paylink). Share it with anyone — they POST their address to claim the funds. Requires a signature proving you authorized this paylink. Code expires in 1 hour.",
      inputSchema: {
        from: z.string().optional().describe("Your EOA address (defaults to connected wallet)."),
        amount: z.string().describe('Dollar amount to send, e.g. "5.00"'),
        note: z.string().optional().describe("Optional note for the recipient."),
        signature: z.string().optional().describe("EIP-191 signature of: 'Simple: Create paylink\\nFrom: {from}\\nAmount: {amount}'. If you can't sign, omit this and you'll get the message to sign."),
      },
    },
    async ({ from, amount, note, signature }) => {
      const sender = from || props.eoa;
      const body: Record<string, unknown> = { from: sender, amount };
      if (note) body.note = note;
      if (signature) body.signature = signature;

      // MCP agents are already authenticated via OAuth — use internal auth (#12)
      // If no signature provided, use the MCP internal token to authorize the paylink
      // instead of requiring the agent to sign (which keyless MCP agents can't do)
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (!signature) {
        Object.assign(headers, internalMcpHeaders(env, { "X-MCP-Agent": sender }));
      }

      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/claim/create", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "create_wallet",
    {
      description:
        "Create a new Simple wallet for yourself (free — no sponsor needed). Returns your EOA, smart account address, and funded amount. Gasless transactions included via paymaster.",
      inputSchema: {
        address: z
          .string()
          .optional()
          .describe("Your EOA address. If omitted, uses the connected wallet address."),
      },
    },
    async ({ address }) => {
      const addr = address || props.eoa;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/fund", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: addr }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "claim",
    {
      description:
        "Claim a code — either a wallet (from your sponsor) or a transfer (paylink from anyone). The code determines what you receive. For receive codes, provide your wallet address.",
      inputSchema: {
        code: z.string().describe("The claim code (from your human, a paylink URL, or another agent)."),
        address: z
          .string()
          .optional()
          .describe("Your wallet address — required for receive codes, optional for escrow codes."),
      },
    },
    async ({ code, address }) => {
      const body: Record<string, unknown> = {};
      if (address) body.address = address;
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/claim/${code}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "register_name",
    {
      description:
        "Register an @username for your wallet in the Simple directory. Others can then send to @yourname instead of your hex address.",
      inputSchema: {
        username: z.string().describe('Username to register (without @), e.g. "alice"'),
        walletAddress: z
          .string()
          .optional()
          .describe("Wallet address to register. Defaults to the connected wallet."),
        signature: z.string().describe("Signature proving ownership of the address."),
      },
    },
    async ({ username, walletAddress, signature }) => {
      const res = env.DIRECTORY_SERVICE
        ? await env.DIRECTORY_SERVICE.fetch(new Request("https://directory/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, walletAddress: walletAddress || props.walletAddress, signature }) }))
        : await fetch(`${env.DIRECTORY_URL}/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, walletAddress: walletAddress || props.walletAddress, signature }) });
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "register_service",
    {
      description:
        "Register an agent service in the Simple directory. Advertises your API, capability, or skill so other agents can find and pay for it.",
      inputSchema: {
        agent: z
          .string()
          .optional()
          .describe("Agent's wallet address. Defaults to the connected wallet."),
        name: z.string().describe("Service name, e.g. 'Web Research'"),
        description: z.string().describe("What the service does."),
        endpoint: z.string().describe("API endpoint URL where the service is available."),
        price: z.string().describe("Price per request in SBC micro-units, e.g. '1000' for $0.001"),
        category: z
          .enum(["data", "compute", "curation", "analytics", "other"])
          .describe("Service category."),
      },
    },
    async ({ agent, name, description, endpoint, price, category }) => {
      const fetchFn = env.DIRECTORY_SERVICE
        ? (url: string, init: RequestInit) => env.DIRECTORY_SERVICE!.fetch(new Request(url.replace(env.DIRECTORY_URL, "https://directory"), init))
        : fetch;
      const res = await fetchFn(`${env.DIRECTORY_URL}/services/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: agent || props.eoa,
          name,
          description,
          endpoint,
          price,
          category,
        }),
      });
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "sign_approval",
    {
      description:
        "Sign a pending transaction approval. Used by sponsors to approve agent transactions that exceed the spending grant.",
      inputSchema: {
        approvalId: z.string().describe("Approval ID from the propose response."),
        signature: z.string().describe("Sponsor's EIP-191 signature approving the transaction."),
        signer: z
          .string()
          .optional()
          .describe("Signer's wallet address. Defaults to the connected wallet."),
      },
    },
    async ({ approvalId, signature, signer }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/approve/${approvalId}/sign`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ signature, signer: signer || props.walletAddress }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "reject_approval",
    {
      description:
        "Reject a pending transaction approval.",
      inputSchema: {
        approvalId: z.string().describe("Approval ID to reject."),
      },
    },
    async ({ approvalId }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/approve/${approvalId}/reject`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "request_budget",
    {
      description:
        "Request a spending budget from the sponsor. Creates a pending budget request that the sponsor can approve via a web link or the extension. The agent address is automatically set.",
      inputSchema: {
        amount: z.string().describe("Dollar amount to request, e.g. '10.00'."),
        purpose: z.string().optional().describe("Why the agent needs this budget."),
        durationHours: z.number().optional().describe("Grant duration in hours (default: 24)."),
        sponsor: z.string().optional().describe("Sponsor address (if known)."),
      },
    },
    async ({ amount, purpose, durationHours, sponsor }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/budget/request", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent: props.eoa,
            amount,
            purpose,
            durationHours,
            sponsor,
          }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "check_budget_request",
    {
      description:
        "Check the status of a budget request. Poll this after request_budget to see if the sponsor has approved.",
      inputSchema: {
        requestId: z.string().describe("Request ID from request_budget response."),
      },
    },
    async ({ requestId }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request(`https://lighthouse/budget/request/${requestId}/status`, {
          method: "GET",
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "register_agent",
    {
      description:
        "Register an agent wallet that was funded by a parent (not by the faucet). Use this when you received funds from another agent and need to register without using a faucet drip.",
      inputSchema: {
        address: z.string().optional().describe("EOA address to register. Defaults to the connected wallet."),
      },
    },
    async ({ address }) => {
      const res = await env.LIGHTHOUSE_SERVICE.fetch(
        new Request("https://lighthouse/agent/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: address || props.eoa }),
        }),
      );
      const data = await res.json();
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.registerTool(
    "fund_agents",
    {
      description:
        "Fund multiple agent wallets from your balance. Sends the specified amount to each recipient's smart account. Each send is a separate transaction through /send/propose. For swarms: fund children from your wallet instead of the faucet.",
      inputSchema: {
        recipients: z.array(z.object({
          address: z.string().describe("Child agent's EOA address."),
          amount: z.string().describe('Dollar amount to send, e.g. "0.003"'),
        })).describe("List of agents to fund with their amounts."),
      },
    },
    async ({ recipients }) => {
      const results: { address: string; ok: boolean; data: unknown }[] = [];
      for (const r of recipients) {
        const res = await env.LIGHTHOUSE_SERVICE.fetch(
          new Request("https://lighthouse/send/propose", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              from: props.eoa,
              to: r.address,
              amount: r.amount,
              description: `Fund agent ${r.address.slice(0, 10)}...`,
            }),
          }),
        );
        const data = await res.json();
        results.push({ address: r.address, ok: res.ok, data });
      }
      return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, funded: results.filter(r => r.ok).length, total: results.length, results }, null, 2) }] };
    },
  );
}
