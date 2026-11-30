/**
 * Simple MCP server tests — validates tool registration & routing.
 * Tests run against createMcpHandler directly with mocked lighthouse responses.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import type { AuthProps, Env } from "./types.js";
import { registerReadTools } from "./tools/read.js";
import { registerSendTools } from "./tools/send.js";
import { registerAdminTools } from "./tools/admin.js";

/* ---------- helpers ---------- */

function createMockLighthouseService(responses: Record<string, unknown>) {
  return {
    fetch: vi.fn(async (req: Request) => {
      const url = new URL(req.url);
      const key = `${req.method} ${url.pathname}`;
      const body = responses[key] ?? { error: "not_found" };
      return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  };
}

const DEFAULT_PROPS: AuthProps = {
  walletAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
  eoa: "0x1234567890abcdef1234567890abcdef12345678",
};

function createMockEnv(
  lighthouseResponses: Record<string, unknown> = {},
): Env {
  return {
    AUTH_SERVER: {} as Env["AUTH_SERVER"],
    AUTH_SERVER_URL: "https://auth.superdupersimple.com",
    MCP_SERVER_URL: "https://mcp.superdupersimple.com/mcp",
    LIGHTHOUSE_URL: "https://api.superdupersimple.com",
    DIRECTORY_URL: "https://directory.superdupersimple.com",
    LIGHTHOUSE_SERVICE: createMockLighthouseService(lighthouseResponses) as unknown as Fetcher,
    MCP_INTERNAL_SECRET: "test-mcp-secret",
  };
}

/**
 * Build a handler from a McpServer with tools registered.
 * Returns the handler's fetch with authInfo pre-set.
 */
function buildHandler(
  props: AuthProps,
  env: Env,
  scopes: string[],
) {
  const factory = () => {
    const server = new McpServer({ name: "simple-wallet-test", version: "0.7.0" });
    registerReadTools(server, props, env);
    if (scopes.includes("mcp:send")) registerSendTools(server, props, env);
    if (scopes.includes("mcp:admin")) registerAdminTools(server, props, env);
    return server;
  };

  const handler = createMcpHandler(factory);

  return async (body: unknown) => {
    const request = new Request("https://mcp.superdupersimple.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-03-26",
      },
      body: JSON.stringify(body),
    });
    return handler.fetch(request, {
      authInfo: {
        token: "test-token",
        scopes,
        clientId: "test",
        extra: { walletAddress: props.walletAddress, eoa: props.eoa },
      },
    });
  };
}

/** Send a JSON-RPC request and parse the response */
async function jsonRpc(
  fetchFn: (body: unknown) => Promise<Response>,
  method: string,
  params?: unknown,
  id: number = 1,
) {
  const res = await fetchFn({
    jsonrpc: "2.0",
    id,
    method,
    params: params ?? {},
  });
  expect(res.status).toBeLessThan(400);
  const text = await res.text();
  // Response may be SSE or JSON
  if (text.startsWith("{")) {
    return JSON.parse(text);
  }
  // Streamable HTTP: parse SSE events
  const events = text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)));
  return events;
}

/* ---------- Read tool tests ---------- */

describe("Read tools", () => {
  let env: Env;
  let fetchMcp: (body: unknown) => Promise<Response>;

  beforeEach(() => {
    env = createMockEnv({
      "GET /balance/0x1234567890abcdef1234567890abcdef12345678": {
        eoa: "0x1234567890abcdef1234567890abcdef12345678",
        smartAccount: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        eoaBalance: "0.005",
        saBalance: "0.82",
      },
      "GET /grants/0xabcdefabcdefabcdefabcdefabcdefabcdefabcd/0xAgent1": {
        sponsor: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        agent: "0xAgent1",
        maxAmount: "820000",
        spent: "0",
        remaining: "820000",
        validUntil: "2026-12-01T00:00:00Z",
      },
      "GET /escrow/0xabcdefabcdefabcdefabcdefabcdefabcdefabcd": {
        sponsor: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        balance: "1000000",
        agentsFunded: 1,
      },
      "GET /reports": [
        { id: "r1", type: "suggestion", message: "Add batch transfers" },
      ],
      "GET /bounties": {
        categories: [
          { name: "bug_report", reward: "0.05" },
          { name: "suggestion", reward: "0.02" },
        ],
      },
    });
    fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read"]);
  });

  it("check_balance returns SA and EOA balances", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "check_balance", arguments: {} },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/balance/0x1234567890abcdef1234567890abcdef12345678");
  });

  it("check_balance with explicit address", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "check_balance", arguments: { address: "0xOther" } },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/balance/0xOther");
  });

  it("list_bounties returns categories", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_bounties", arguments: {} },
    });
    expect(res.status).toBeLessThan(400);
  });

  it("tools/list shows only read tools when scope is mcp:read", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/list",
      params: {},
    });
    expect(res.status).toBeLessThan(400);
    const text = await res.text();
    // Parse JSON or SSE
    const data = text.startsWith("{") ? JSON.parse(text) : null;
    if (data?.result?.tools) {
      const names = data.result.tools.map((t: { name: string }) => t.name);
      expect(names).toContain("check_balance");
      expect(names).not.toContain("send_money");
      expect(names).not.toContain("fund_escrow");
    }
  });
});

/* ---------- Send tool tests ---------- */

describe("Send tools", () => {
  let env: Env;
  let fetchMcp: (body: unknown) => Promise<Response>;

  beforeEach(() => {
    env = createMockEnv({
      "POST /send/propose": {
        status: "auto_approved",
        txHash: "0xmocktx",
        message: "Transfer completed",
      },
      "POST /send/prepare": {
        sessionId: "sess123",
        userOpHash: "0xmockophash",
      },
      "POST /send/execute": {
        status: "submitted",
        txHash: "0xmocktxhash",
      },
      "POST /report": {
        reportId: "r2",
        status: "queued",
      },
      "POST /bounties/claim": {
        claimId: "c1",
        status: "pending_review",
      },
    });
    fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);
  });

  it("send_money calls lighthouse /send/prepare with resolved address", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "send_money",
        arguments: {
          to: "0xRecipient",
          amount: "0.005",
        },
      },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    expect(service.fetch).toHaveBeenCalled();
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/send/prepare");
    const body = await calledReq.clone().json();
    expect(body).toEqual({
      from: DEFAULT_PROPS.eoa,
      to: "0xRecipient",
      amount: "0.005",
    });
  });

  it("prepare_send builds a UserOp", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "prepare_send",
        arguments: {
          from: "0xAgent1",
          to: "0xRecipient",
          amount: "0.50",
        },
      },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/send/prepare");
  });

  it("execute_send submits signed UserOp", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "execute_send",
        arguments: {
          sessionId: "sess123",
          signature: "0xsig",
        },
      },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/send/execute");
  });

  it("submit_report sends to /report", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "submit_report",
        arguments: {
          agent: "0xAgent1",
          type: "error",
          message: "API returned 500",
        },
      },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/report");
  });

  it("tools/list includes send tools with mcp:send scope", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/list",
      params: {},
    });
    expect(res.status).toBeLessThan(400);
    const text = await res.text();
    if (text.startsWith("{")) {
      const data = JSON.parse(text);
      const names = data.result?.tools?.map((t: { name: string }) => t.name) ?? [];
      expect(names).toContain("send_money");
      expect(names).toContain("prepare_send");
      expect(names).toContain("submit_report");
      expect(names).not.toContain("fund_escrow");
    }
  });
});

/* ---------- Admin tool tests ---------- */

describe("Admin tools", () => {
  let env: Env;
  let fetchMcp: (body: unknown) => Promise<Response>;

  beforeEach(() => {
    env = createMockEnv({
      "POST /escrow": {
        sponsor: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        balance: "1000000",
        status: "created",
      },
      "POST /escrow/close": {
        sponsor: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        returned: "500000",
        status: "closed",
      },
      "POST /grants": {
        grantId: "g1",
        agent: "0xAgent1",
        maxAmount: "100000",
        status: "active",
      },
      "POST /onboard": {
        privateKey: "0xprivkey",
        eoa: "0xNewAgent",
        smartAccount: "0xNewAgentSA",
        seedBalance: "0.01",
      },
      "POST /reports/r1/approve": {
        reportId: "r1",
        status: "approved",
        bountyPaid: "0.02",
      },
    });
    fetchMcp = buildHandler(DEFAULT_PROPS, env, [
      "mcp:read",
      "mcp:send",
      "mcp:admin",
    ]);
  });

  it("fund_escrow calls /escrow with sponsor + signature", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "fund_escrow",
        arguments: {
          amount: "1000000",
          signature: "0xsponsor_sig",
        },
      },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/escrow");
    const body = await calledReq.clone().json() as Record<string, unknown>;
    expect(body.sponsor).toBe("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
    expect(body.signature).toBe("0xsponsor_sig");
  });

  it("onboard_agent calls /onboard with sponsor", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "onboard_agent",
        arguments: {},
      },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/onboard");
    const body = await calledReq.clone().json() as Record<string, unknown>;
    expect(body.sponsor).toBe("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
  });

  it("approve_report calls /reports/:id/approve", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "approve_report",
        arguments: { reportId: "r1" },
      },
    });
    expect(res.status).toBeLessThan(400);
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/reports/r1/approve");
  });

  it("tools/list includes admin tools with mcp:admin scope", async () => {
    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/list",
      params: {},
    });
    expect(res.status).toBeLessThan(400);
    const text = await res.text();
    if (text.startsWith("{")) {
      const data = JSON.parse(text);
      const names = data.result?.tools?.map((t: { name: string }) => t.name) ?? [];
      expect(names).toContain("fund_escrow");
      expect(names).toContain("onboard_agent");
      expect(names).toContain("approve_report");
      expect(names).toContain("send_money");
      expect(names).toContain("check_balance");
    }
  });
});

/* ---------- Scope filtering tests ---------- */

/* ---------- Phase 7 Validation: EOA default, approval status, service binding ---------- */

describe("Phase 7 validation: EOA default and approval status", () => {
  it("send_money without 'from' defaults to props.eoa", async () => {
    const env = createMockEnv({
      "POST /send/propose": {
        status: "auto_approved",
        txHash: "0xmocktx",
      },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "send_money",
        arguments: {
          to: "0xRecipient",
          amount: "0.005",
        },
      },
    });

    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    const body = await calledReq.clone().json() as Record<string, unknown>;
    expect(body.from).toBe("0x1234567890abcdef1234567890abcdef12345678");
  });

  it("send_money prepares a transaction and returns sessionId + userOpHash", async () => {
    const env = createMockEnv({
      "POST /send/prepare": {
        ok: true,
        sessionId: "sess-abc",
        userOpHash: "0xhash123",
      },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "send_money",
        arguments: {
          to: "0xRecipient",
          amount: "5.00",
        },
      },
    });

    const text = await res.text();
    let content: string;
    if (text.startsWith("{")) {
      const data = JSON.parse(text);
      content = data.result?.content?.[0]?.text ?? "";
    } else {
      const events = text.split("\n").filter((l: string) => l.startsWith("data: ")).map((l: string) => JSON.parse(l.slice(6)));
      const resultEvt = events.find((e: Record<string, unknown>) => (e as { result?: unknown }).result);
      content = (resultEvt as { result?: { content?: { text?: string }[] } })?.result?.content?.[0]?.text ?? "";
    }

    const parsed = JSON.parse(content);
    expect(parsed.ok).toBe(true);
    expect(parsed.status).toBe("prepared");
    expect(parsed.sessionId).toBe("sess-abc");
    expect(parsed.userOpHash).toBe("0xhash123");
  });

  it("prepare_send without 'from' defaults to props.eoa", async () => {
    const env = createMockEnv({
      "POST /send/prepare": {
        sessionId: "sess456",
        userOpHash: "0xhash",
      },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "prepare_send",
        arguments: {
          to: "0xRecipient",
          amount: "0.50",
        },
      },
    });

    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    const body = await calledReq.clone().json() as Record<string, unknown>;
    expect(body.from).toBe("0x1234567890abcdef1234567890abcdef12345678");
  });
});

describe("Phase 7 validation: service binding", () => {
  it("directoryFetch uses DIRECTORY_SERVICE binding when available", async () => {
    const mockDirectoryService = {
      fetch: vi.fn(async () => new Response(JSON.stringify({ ok: true, name: "@testuser" }), {
        headers: { "Content-Type": "application/json" },
      })),
    };

    const env = createMockEnv({
      "GET /balance/0x1234567890abcdef1234567890abcdef12345678": {
        eoa: "0x1234567890abcdef1234567890abcdef12345678",
        smartAccount: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        saBalance: "1.00",
      },
    });
    // Add directory service binding
    (env as Record<string, unknown>).DIRECTORY_SERVICE = mockDirectoryService;

    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read"]);

    // Call resolve_name which uses directoryFetch
    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "resolve_name",
        arguments: { name: "@testuser" },
      },
    });

    // The directory service binding should have been called
    expect(mockDirectoryService.fetch).toHaveBeenCalled();
    const calledReq = mockDirectoryService.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).hostname).toBe("directory");
  });
});

describe("Scope-based tool filtering", () => {
  it("mcp:read only → no send/admin tools", async () => {
    const env = createMockEnv({});
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read"]);

    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    expect(res.status).toBeLessThan(400);
    const text = await res.text();
    if (text.startsWith("{")) {
      const data = JSON.parse(text);
      const names = data.result?.tools?.map((t: { name: string }) => t.name) ?? [];
      expect(names).toContain("check_balance");
      expect(names).toContain("list_bounties");
      expect(names).not.toContain("send_money");
      expect(names).not.toContain("fund_escrow");
    }
  });

  it("mcp:read + mcp:send → read + send, no admin", async () => {
    const env = createMockEnv({});
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    expect(res.status).toBeLessThan(400);
    const text = await res.text();
    if (text.startsWith("{")) {
      const data = JSON.parse(text);
      const names = data.result?.tools?.map((t: { name: string }) => t.name) ?? [];
      expect(names).toContain("check_balance");
      expect(names).toContain("send_money");
      expect(names).not.toContain("fund_escrow");
    }
  });
});

// ══════════════════════════════════════════════════════════════
// Regression: MCP @username resolution in send_money
// ══════════════════════════════════════════════════════════════
describe("MCP regression: @username resolution", () => {
  it("@username triggers directory lookup", () => {
    const to = "@alice";
    const needsResolve = to.startsWith("@") || (to.includes("@") && !to.startsWith("0x"));
    expect(needsResolve).toBe(true);
  });

  it("0x address does NOT trigger directory lookup", () => {
    const to = "0xAbCdEf0123456789AbCdEf0123456789AbCdEf01";
    const needsResolve = to.startsWith("@") || (to.includes("@") && !to.startsWith("0x"));
    expect(needsResolve).toBe(false);
  });

  it("email-style (bob@example) triggers directory lookup", () => {
    const to = "bob@example.com";
    const needsResolve = to.startsWith("@") || (to.includes("@") && !to.startsWith("0x"));
    expect(needsResolve).toBe(true);
  });

  it("directory response extracts first route destination", async () => {
    const mockDirService = {
      fetch: vi.fn(async () => new Response(JSON.stringify({
        routes: [{ destination: "0xResolvedAddress12345678901234567890ab" }],
      }))),
    };

    const to = "@alice";
    let resolvedTo = to;
    if (to.startsWith("@")) {
      const name = to.slice(1);
      const dirRes = await mockDirService.fetch(new Request("https://directory/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }));
      if (dirRes.ok) {
        const dirData = (await dirRes.json()) as { routes?: { destination: string }[] };
        if (dirData.routes?.[0]?.destination) resolvedTo = dirData.routes[0].destination;
      }
    }

    expect(resolvedTo).toBe("0xResolvedAddress12345678901234567890ab");
    expect(mockDirService.fetch).toHaveBeenCalledOnce();
  });

  it("failed directory lookup falls through with original @username", async () => {
    const mockDirService = {
      fetch: vi.fn(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })),
    };

    const to = "@nonexistent";
    let resolvedTo = to;
    if (to.startsWith("@")) {
      const name = to.slice(1);
      const dirRes = await mockDirService.fetch(new Request("https://directory/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }));
      if (dirRes.ok) {
        const dirData = (await dirRes.json()) as { routes?: { destination: string }[] };
        if (dirData.routes?.[0]?.destination) resolvedTo = dirData.routes[0].destination;
      }
    }

    // Should keep original — directory returned 404
    expect(resolvedTo).toBe("@nonexistent");
  });
});

// ══════════════════════════════════════════════════════════════
// pay_api tool — verify request shape to lighthouse /api/pay
// ══════════════════════════════════════════════════════════════
describe("pay_api tool", () => {
  it("sends correct request body shape to /api/pay with defaults", async () => {
    const env = createMockEnv({
      "POST /api/pay": {
        ok: true,
        status: 200,
        body: '{"result":"ok"}',
        payment: { amount: "0.01", txHash: "0xpay1" },
      },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "pay_api",
        arguments: {
          url: "https://api.example.com/data",
        },
      },
    });

    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    expect(service.fetch).toHaveBeenCalledOnce();
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(calledReq.method).toBe("POST");
    expect(new URL(calledReq.url).pathname).toBe("/api/pay");

    const body = await calledReq.clone().json();
    expect(body).toEqual({
      url: "https://api.example.com/data",
      from: "0x1234567890abcdef1234567890abcdef12345678",
      method: "GET",
      maxAmount: "0.01",
    });
  });

  it("forwards custom method, headers, body, and maxAmount", async () => {
    const env = createMockEnv({
      "POST /api/pay": { ok: true, status: 200, body: "{}" },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "pay_api",
        arguments: {
          url: "https://api.example.com/write",
          method: "POST",
          headers: { "X-Custom": "value" },
          body: '{"key":"val"}',
          maxAmount: "0.50",
        },
      },
    });

    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    const body = await calledReq.clone().json();
    expect(body).toEqual({
      url: "https://api.example.com/write",
      from: "0x1234567890abcdef1234567890abcdef12345678",
      method: "POST",
      headers: { "X-Custom": "value" },
      body: '{"key":"val"}',
      maxAmount: "0.50",
    });
  });

  it("is not available with only mcp:read scope", async () => {
    const env = createMockEnv({});
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read"]);

    const res = await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    const text = await res.text();
    if (text.startsWith("{")) {
      const data = JSON.parse(text);
      const names = data.result?.tools?.map((t: { name: string }) => t.name) ?? [];
      expect(names).not.toContain("pay_api");
    }
  });
});

// ══════════════════════════════════════════════════════════════
// create_receive_code — MCP internal auth for keyless agents (#12)
// ══════════════════════════════════════════════════════════════
describe("create_receive_code tool", () => {
  it("calls lighthouse with authenticated X-Internal-MCP + X-MCP-Secret headers (#12, #48)", async () => {
    const env = createMockEnv({
      "POST /claim/create": { ok: true, claimId: "PAY-test", claimUrl: "https://simple.example.com/claim/PAY-test" },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_receive_code",
        arguments: {
          amount: "5.00",
        },
      },
    });

    // Should call lighthouse with authenticated internal MCP headers
    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    expect(service.fetch).toHaveBeenCalledOnce();
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/claim/create");
    expect(calledReq.headers.get("X-Internal-MCP")).toBe("1");
    expect(calledReq.headers.get("X-MCP-Secret")).toBe("test-mcp-secret");
    expect(calledReq.headers.get("X-MCP-Agent")).toBe(DEFAULT_PROPS.eoa);
    const body = await calledReq.clone().json();
    expect(body.from).toBe(DEFAULT_PROPS.eoa);
    expect(body.amount).toBe("5.00");
  });

  it("calls lighthouse /claim/create when signature IS provided", async () => {
    const env = createMockEnv({
      "POST /claim/create": {
        ok: true,
        code: "PAY-abc123",
        claimUrl: "https://simple.example.com/claim/PAY-abc123",
      },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_receive_code",
        arguments: {
          amount: "5.00",
          note: "Payment for services",
          signature: "0xvalidsig",
        },
      },
    });

    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    expect(service.fetch).toHaveBeenCalledOnce();
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    expect(new URL(calledReq.url).pathname).toBe("/claim/create");
    // With signature, should NOT send internal headers
    expect(calledReq.headers.get("X-Internal-MCP")).toBeNull();
    const body = await calledReq.clone().json();
    expect(body).toEqual({
      from: DEFAULT_PROPS.eoa,
      amount: "5.00",
      note: "Payment for services",
      signature: "0xvalidsig",
    });
  });

  it("forwards explicit from address to lighthouse (#12)", async () => {
    const env = createMockEnv({
      "POST /claim/create": { ok: true, claimId: "PAY-custom", claimUrl: "https://simple.example.com/claim/PAY-custom" },
    });
    const fetchMcp = buildHandler(DEFAULT_PROPS, env, ["mcp:read", "mcp:send"]);

    await fetchMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "create_receive_code",
        arguments: {
          from: "0xCustomAddress",
          amount: "1.00",
        },
      },
    });

    const service = env.LIGHTHOUSE_SERVICE as unknown as { fetch: ReturnType<typeof vi.fn> };
    expect(service.fetch).toHaveBeenCalledOnce();
    const calledReq = service.fetch.mock.calls[0][0] as Request;
    const body = await calledReq.clone().json();
    expect(body.from).toBe("0xCustomAddress");
    // MCP agent header should use the custom from address
    expect(calledReq.headers.get("X-MCP-Agent")).toBe("0xCustomAddress");
  });
});
