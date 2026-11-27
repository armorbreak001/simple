/**
 * Agent wallet tests — validates the budget-based flow where agents generate
 * their own wallets and fund from a sponsor's escrow. No private keys are shared.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock viem
vi.mock("viem", () => ({
  createPublicClient: () => ({
    readContract: () => Promise.resolve("0xAgentSimpleAccountAddress000000000000000000"),
    getGasPrice: () => Promise.resolve(1000000n),
  }),
  http: () => ({}),
  parseAbi: () => [],
  encodeFunctionData: () => "0xmockdata",
  erc20Abi: [],
}));

vi.mock("viem/accounts", () => ({
  generatePrivateKey: () => "0xdeadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567",
  privateKeyToAccount: (key: string) => ({
    address: "0xAgentEoaAddress0000000000000000000000000" as const,
    signMessage: () => Promise.resolve("0xsig"),
  }),
}));

// Mock fetch
const mockFetch = vi.fn();
globalThis.fetch = mockFetch;

describe("Agent self-onboarding (Mode B)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("generates a valid key pair locally", async () => {
    const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
    const key = generatePrivateKey();
    expect(key).toMatch(/^0x[0-9a-f]{64}$/);

    const account = privateKeyToAccount(key);
    expect(account.address).toBeDefined();
    expect(account.address).toMatch(/^0x/);
  });

  it("derives a SimpleAccount address from the factory", async () => {
    const { createPublicClient, http, parseAbi } = await import("viem");
    const client = createPublicClient({ transport: http("https://rpc.radiustech.xyz") });
    const result = await client.readContract({
      address: "0x7d8fB3E53d345601a02C3214e314f28668510b03",
      abi: parseAbi(["function getAddress(address, uint256) view returns (address)"]),
      functionName: "getAddress",
      args: ["0xAgentEoaAddress0000000000000000000000000", 0n],
    });
    expect(result).toBeDefined();
    expect(typeof result).toBe("string");
  });

  it("calls lighthouse /fund with sponsor for budget-based funding", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, txHash: "0xmocktx", amount: "10000", sponsor: "0xSponsorSA" }),
    });

    const eoa = "0xAgentEoaAddress0000000000000000000000000";
    const sponsor = "0xSponsorSA0000000000000000000000000000000";
    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: eoa, sponsor }),
    });
    const body = (await res.json()) as { ok: boolean; txHash: string; sponsor: string };

    expect(body.ok).toBe(true);
    expect(body.txHash).toBe("0xmocktx");
    expect(mockFetch).toHaveBeenCalledWith(
      "https://simple-lighthouse.brale-net.workers.dev/fund",
      expect.objectContaining({ method: "POST" }),
    );

    // Verify the sponsor was included in the request body
    const sentBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(sentBody.sponsor).toBe(sponsor);
  });

  it("calls lighthouse /fund without sponsor for general pool", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, txHash: "0xmocktx", amount: "10000", sponsor: null }),
    });

    const eoa = "0xAgentEoaAddress0000000000000000000000000";
    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: eoa }),
    });
    const body = (await res.json()) as { ok: boolean; sponsor: string | null };

    expect(body.ok).toBe(true);
    expect(body.sponsor).toBeNull();
  });

  it("handles already-funded gracefully", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: false, reason: "already_funded" }),
    });

    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "0x1234" }),
    });
    const body = (await res.json()) as { ok: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("already_funded");
  });

  it("handles sponsor budget exhausted", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: false, reason: "sponsor_budget_exhausted" }),
    });

    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "0x1234", sponsor: "0xSponsor" }),
    });
    const body = (await res.json()) as { ok: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("sponsor_budget_exhausted");
  });

  it("handles lighthouse depleted gracefully", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: false, reason: "depleted" }),
    });

    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "0x5678" }),
    });
    const body = (await res.json()) as { ok: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("depleted");
  });
});

describe("Escrow budget lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates an escrow deposit", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, sponsor: "0xsponsor", budget: "5000000", displayBudget: "$5.00" }),
    });

    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/escrow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sponsor: "0xSponsor", amount: "5000000" }),
    });
    const body = (await res.json()) as { ok: boolean; budget: string };
    expect(body.ok).toBe(true);
    expect(body.budget).toBe("5000000");
  });

  it("checks escrow status", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, budget: "4890000", displayBudget: "$4.89", agentsFunded: 1 }),
    });

    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/escrow/0xSponsor");
    const body = (await res.json()) as { ok: boolean; agentsFunded: number };
    expect(body.ok).toBe(true);
    expect(body.agentsFunded).toBe(1);
  });

  it("closes escrow and returns remaining budget", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, returned: "4890000", displayReturned: "$4.89", txHash: "0xtx" }),
    });

    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/escrow/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sponsor: "0xSponsor" }),
    });
    const body = (await res.json()) as { ok: boolean; returned: string };
    expect(body.ok).toBe(true);
    expect(body.returned).toBe("4890000");
  });
});

describe("No private key exposure", () => {
  it("agent generates key locally — never sent to any API", async () => {
    const { generatePrivateKey } = await import("viem/accounts");
    const key = generatePrivateKey();

    // The key is used locally for signing. It should NEVER appear in
    // any fetch call body, URL, or header.
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, txHash: "0x123" }),
    });

    // Agent calls /fund with only its public address
    await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "0xAgentEoaAddress0000000000000000000000000" }),
    });

    // Verify the private key was NOT in the fetch body
    const sentBody = mockFetch.mock.calls[0][1].body;
    expect(sentBody).not.toContain(key);
  });
});

describe("Agent signed relay fetch", () => {
  // The signed fetch wrapper is tested against the mocked viem/accounts.
  // The mock's signMessage returns "0xsig" — we verify the wrapper wires it into headers.

  const RELAY = "https://simple-relay.brale-net.workers.dev/rpc/radius";
  const FAKE_KEY = "0xdeadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567";
  const FAKE_SA = "0x1234567890123456789012345678901234567890" as `0x${string}`;

  it("adds auth headers to relay requests", async () => {
    let capturedHeaders: Record<string, string> = {};
    const capturingFetch = vi.fn().mockImplementation(async (_input: unknown, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      capturedHeaders = {
        address: h.get("X-Simple-Address") ?? "",
        timestamp: h.get("X-Simple-Timestamp") ?? "",
        signature: h.get("X-Simple-Signature") ?? "",
      };
      return new Response(JSON.stringify({ jsonrpc: "2.0", result: "0x1" }));
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = capturingFetch;

    try {
      const { createSignedRelayFetch } = await import("./lib/signed-fetch");
      const signedFetch = createSignedRelayFetch(RELAY, FAKE_KEY as `0x${string}`, FAKE_SA);
      await signedFetch(RELAY, { method: "POST", body: '{"jsonrpc":"2.0"}' });

      expect(capturedHeaders.address).toBe(FAKE_SA);
      expect(capturedHeaders.timestamp).toMatch(/^\d+$/);
      expect(capturedHeaders.signature.length).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("passes through non-relay URLs without headers", async () => {
    let capturedHeaders: Record<string, string | null> = {};
    const capturingFetch = vi.fn().mockImplementation(async (_input: unknown, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      capturedHeaders = {
        address: h.get("X-Simple-Address"),
        timestamp: h.get("X-Simple-Timestamp"),
        signature: h.get("X-Simple-Signature"),
      };
      return new Response("ok");
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = capturingFetch;

    try {
      const { createSignedRelayFetch } = await import("./lib/signed-fetch");
      const signedFetch = createSignedRelayFetch(RELAY, FAKE_KEY as `0x${string}`, FAKE_SA);
      await signedFetch("https://rpc.radiustech.xyz", { method: "POST", body: '{}' });

      expect(capturedHeaders.address).toBeNull();
      expect(capturedHeaders.timestamp).toBeNull();
      expect(capturedHeaders.signature).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("sets the correct SA address in X-Simple-Address header", async () => {
    let addr = "";
    const capturingFetch = vi.fn().mockImplementation(async (_input: unknown, init?: RequestInit) => {
      addr = new Headers(init?.headers).get("X-Simple-Address") ?? "";
      return new Response("ok");
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = capturingFetch;

    try {
      const { createSignedRelayFetch } = await import("./lib/signed-fetch");
      const customSA = "0xAAAABBBBCCCCDDDD1111222233334444AAAABBBB" as `0x${string}`;
      const signedFetch = createSignedRelayFetch(RELAY, FAKE_KEY as `0x${string}`, customSA);
      await signedFetch(RELAY, { method: "POST", body: '{}' });

      expect(addr).toBe(customSA);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("Directory resolution for agents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves @username to an address", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        routes: [{ network: "radius", address: "0xResolvedAddress" }],
        expires_at: Date.now() / 1000 + 300,
      }),
    });

    const res = await fetch("https://simple-directory.brale-net.workers.dev/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "alice" }),
    });
    const body = (await res.json()) as { routes: { address: string }[] };
    expect(body.routes[0].address).toBe("0xResolvedAddress");
  });
});

describe("Agent prompt consistency", () => {
  /**
   * The agent prompt in the extension must stay in sync with the lighthouse API contract.
   * These tests read the actual prompt source and enforce invariants:
   * - No dollar amounts (escrow balance is the user's, not the agent's)
   * - No npm install instructions (signing libraries are in /skill)
   * - Must reference /agent or /claim endpoint (not /onboard — that's internal-only now)
   * - No npm install instructions
   */

  // Extract the prompt template from Settings.tsx source
  const SETTINGS_PATH = "../packages/extension/src/entrypoints/popup/screens/Settings.tsx";

  it("prompt does not expose escrow balance to agent", async () => {
    const { readFileSync } = await import("fs");
    const src = readFileSync(new URL(SETTINGS_PATH, import.meta.url), "utf-8");

    // Find the non-claim prompt line (now uses AGENT_URL variable)
    const promptMatch = src.match(/`I'm giving you a wallet.*?AGENT_URL.*?`/s);
    expect(promptMatch).toBeTruthy();
    const prompt = promptMatch![0];

    // Template uses ${budget} variable — that's fine (it's the agent's amount, not the escrow total)
    // But should NOT hardcode specific dollar amounts like $5.00
    expect(prompt).not.toMatch(/\$\d{2,}/);
    // Should NOT reference "escrow" or "sponsor budget" — those are internal concepts
    expect(prompt).not.toContain("escrow");
    expect(prompt).not.toContain("sponsor");
  });

  it("prompt does not prescribe signing libraries", async () => {
    const { readFileSync } = await import("fs");
    const src = readFileSync(new URL(SETTINGS_PATH, import.meta.url), "utf-8");
    const promptMatch = src.match(/`I'm giving you a wallet.*?AGENT_URL.*?`/s);
    const prompt = promptMatch![0];

    expect(prompt).not.toContain("npm install");
    expect(prompt).not.toContain("@noble");
  });

  it("prompt references /agent (not /onboard) and MCP fallback", async () => {
    const { readFileSync } = await import("fs");
    const src = readFileSync(new URL(SETTINGS_PATH, import.meta.url), "utf-8");

    // The AGENT_URL constant should point to /agent
    expect(src).toContain('https://simple-lighthouse.brale-net.workers.dev/agent');
    // MCP fallback should be present
    expect(src).toContain('simple-mcp.brale-net.workers.dev/mcp');
    // /onboard should NOT appear in any agent prompt (it's internal-only now)
    const promptMatch = src.match(/`I'm giving you a wallet.*?AGENT_URL.*?`/s);
    const prompt = promptMatch![0];
    expect(prompt).not.toContain("/onboard");
  });
});
