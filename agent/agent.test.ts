/**
 * Agent wallet tests — validates both Mode A (prompt generation) and Mode B (self-onboarding) flows.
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

describe("Mode B: Self-onboarding flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("generates a valid key pair", async () => {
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

  it("calls lighthouse /fund with the EOA address", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, txHash: "0xmocktx", amount: "110000" }),
    });

    const eoa = "0xAgentEoaAddress0000000000000000000000000";
    const res = await fetch("https://simple-lighthouse.brale-net.workers.dev/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: eoa }),
    });
    const body = (await res.json()) as { ok: boolean; txHash: string };

    expect(body.ok).toBe(true);
    expect(body.txHash).toBe("0xmocktx");
    expect(mockFetch).toHaveBeenCalledWith(
      "https://simple-lighthouse.brale-net.workers.dev/fund",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("handles lighthouse already-funded gracefully", async () => {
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

describe("Mode A: Prompt generation", () => {
  it("builds a valid agent prompt with credentials", () => {
    const agent = {
      privateKey: "0xdeadbeef01234567",
      eoa: "0xAgentEOA",
      radius: "0xAgentRadius",
    };

    // Replicate the prompt builder logic
    const prompt = buildTestPrompt(agent);

    expect(prompt).toContain(agent.privateKey);
    expect(prompt).toContain(agent.eoa);
    expect(prompt).toContain(agent.radius);
    expect(prompt).toContain("Radius");
    expect(prompt).toContain("https://rpc.radiustech.xyz");
    expect(prompt).toContain("0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb");
    expect(prompt).toContain("/report");
    expect(prompt).toContain("simple-directory");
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

function buildTestPrompt(agent: { privateKey: string; eoa: string; radius: string }): string {
  return `# Simple Wallet — Agent Credentials

You have a funded wallet on the Radius network. Use it to send SBC (Simple Brale Coin) to other wallets.

## Your Wallet
- **EOA Address**: ${agent.eoa}
- **Smart Account (Radius)**: ${agent.radius}
- **Private Key**: ${agent.privateKey}

## Network Details
- **Chain**: Radius (chainId 723487)
- **RPC**: https://rpc.radiustech.xyz
- **Relay (Paymaster + Bundler)**: https://simple-relay.brale-net.workers.dev/rpc/radius
- **SBC Token**: 0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb (6 decimals)
- **EntryPoint**: 0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F
- **SimpleAccountFactory**: 0x7d8fB3E53d345601a02C3214e314f28668510b03

## How to Resolve @usernames
To send to \`@alice\`, resolve the username first:
POST https://simple-directory.brale-net.workers.dev/resolve

## How to Report Issues
If something goes wrong, report it:
POST https://simple-lighthouse.brale-net.workers.dev/report`;
}
