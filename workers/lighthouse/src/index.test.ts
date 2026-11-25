/**
 * Lighthouse Worker tests — validates the /fund endpoint logic.
 * Uses a mock environment with a fake KV namespace and mocked sendDrip.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// We test the HTTP layer by importing the app and using Hono's test helpers
// Since the actual sendDrip depends on chain RPCs, we mock the module.

// Mock the entire module to intercept chain calls
const mockGetAddress = vi.fn();
const mockGetBalance = vi.fn();
const mockSendDrip = vi.fn();

// We'll test using a lightweight approach: build a mock env and call the fetch handler
vi.mock("viem", () => ({
  createPublicClient: () => ({
    readContract: (args: { functionName: string }) => {
      if (args.functionName === "getAddress") return mockGetAddress();
      if (args.functionName === "balanceOf") return mockGetBalance();
      return Promise.resolve(0n);
    },
    getGasPrice: () => Promise.resolve(1000000n),
  }),
  defineChain: (cfg: Record<string, unknown>) => cfg,
  http: () => ({}),
  encodeFunctionData: () => "0xmockdata",
  erc20Abi: [],
  parseAbi: () => [],
}));

vi.mock("viem/accounts", () => ({
  privateKeyToAccount: () => ({
    address: "0x1234567890123456789012345678901234567890",
  }),
}));

vi.mock("permissionless/accounts", () => ({
  toSimpleSmartAccount: () => Promise.resolve({}),
}));

vi.mock("viem/account-abstraction", () => ({
  createBundlerClient: () => ({
    sendUserOperation: () => Promise.resolve("0xmockophash"),
    request: () =>
      Promise.resolve({
        success: true,
        receipt: { transactionHash: "0xmocktxhash" },
      }),
  }),
  createPaymasterClient: () => ({}),
}));

// A simple in-memory KV mock with list support
function createMockKV() {
  const store = new Map<string, string>();
  return {
    get: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    put: vi.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    }),
    list: vi.fn(({ prefix, limit }: { prefix?: string; limit?: number } = {}) => {
      const matching = [...store.keys()]
        .filter((k) => !prefix || k.startsWith(prefix))
        .slice(0, limit ?? 100)
        .map((name) => ({ name }));
      return Promise.resolve({ keys: matching });
    }),
    _store: store,
  };
}

describe("Lighthouse /fund", () => {
  let app: typeof import("./index").default;
  let mockKV: ReturnType<typeof createMockKV>;

  const VALID_ADDRESS = "0xAbCdEf0123456789AbCdEf0123456789AbCdEf01";
  const FUNDER_SA = "0x9999999999999999999999999999999999999999";

  beforeEach(async () => {
    vi.clearAllMocks();
    mockKV = createMockKV();
    mockGetAddress.mockResolvedValue(FUNDER_SA);
    mockGetBalance.mockResolvedValue(1000000n); // $1 balance
    mockSendDrip.mockResolvedValue("0xmocktxhash");

    // Re-import to pick up fresh mocks
    const mod = await import("./index");
    app = mod.default;
  });

  function makeEnv() {
    return {
      FUNDED: mockKV as unknown as KVNamespace,
      REPORTS: createMockKV() as unknown as KVNamespace,
      LIGHTHOUSE_KEY: "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      RADIUS_RPC: "https://rpc.radiustech.xyz",
      RELAY_URL: "https://simple-relay.brale-net.workers.dev/rpc/radius",
    };
  }

  async function postFund(address: string, env = makeEnv()) {
    const req = new Request("http://localhost/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address }),
    });
    return app.fetch(req, env as never);
  }

  it("funds a valid new address", async () => {
    const res = await postFund(VALID_ADDRESS);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; txHash: string };
    expect(body.ok).toBe(true);
    expect(body.txHash).toBeDefined();
    expect(mockKV.put).toHaveBeenCalledWith(
      `funded:${VALID_ADDRESS.toLowerCase()}`,
      expect.any(String)
    );
  });

  it("rejects an already-funded address (409)", async () => {
    // Fund once
    await postFund(VALID_ADDRESS);
    // Fund again — should be deduped
    const res = await postFund(VALID_ADDRESS);
    expect(res.status).toBe(409);
    const body = await res.json() as { reason: string };
    expect(body.reason).toBe("already_funded");
  });

  it("rejects an invalid address (400)", async () => {
    const res = await postFund("not-an-address");
    expect(res.status).toBe(400);
    const body = await res.json() as { reason: string };
    expect(body.reason).toBe("invalid_address");
  });

  it("returns depleted (503) when funder balance is too low", async () => {
    mockGetBalance.mockResolvedValue(100n); // way below $0.11
    const res = await postFund(VALID_ADDRESS);
    expect(res.status).toBe(503);
    const body = await res.json() as { reason: string };
    expect(body.reason).toBe("depleted");
  });

  it("rejects missing body (400)", async () => {
    const req = new Request("http://localhost/fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json",
    });
    const env = makeEnv();
    const res = await app.fetch(req, env as never);
    expect(res.status).toBe(400);
  });
});

describe("Lighthouse /health", () => {
  let app: typeof import("./index").default;
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockKV = createMockKV();
    mockGetAddress.mockResolvedValue("0x9999999999999999999999999999999999999999");
    mockGetBalance.mockResolvedValue(5000000n);
    const mod = await import("./index");
    app = mod.default;
  });

  it("returns health with balance info", async () => {
    const req = new Request("http://localhost/health");
    const env = {
      FUNDED: mockKV as unknown as KVNamespace,
      REPORTS: createMockKV() as unknown as KVNamespace,
      LIGHTHOUSE_KEY: "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      RADIUS_RPC: "https://rpc.radiustech.xyz",
      RELAY_URL: "https://simple-relay.brale-net.workers.dev/rpc/radius",
    };
    const res = await app.fetch(req, env as never);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; balance: string };
    expect(body.ok).toBe(true);
    expect(body.balance).toBe("5000000");
  });
});

describe("Lighthouse /report", () => {
  let app: typeof import("./index").default;
  let reportsKV: ReturnType<typeof createMockKV>;

  beforeEach(async () => {
    vi.clearAllMocks();
    reportsKV = createMockKV();
    mockGetAddress.mockResolvedValue("0x9999999999999999999999999999999999999999");
    mockGetBalance.mockResolvedValue(5000000n);
    const mod = await import("./index");
    app = mod.default;
  });

  function makeEnv() {
    return {
      FUNDED: createMockKV() as unknown as KVNamespace,
      REPORTS: reportsKV as unknown as KVNamespace,
      LIGHTHOUSE_KEY: "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      RADIUS_RPC: "https://rpc.radiustech.xyz",
      RELAY_URL: "https://simple-relay.brale-net.workers.dev/rpc/radius",
    };
  }

  it("accepts a valid report", async () => {
    const req = new Request("http://localhost/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "0xABC", type: "error", message: "transfer reverted" }),
    });
    const res = await app.fetch(req, makeEnv() as never);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; id: string };
    expect(body.ok).toBe(true);
    expect(body.id).toBeDefined();
    expect(reportsKV.put).toHaveBeenCalled();
  });

  it("rejects report with missing fields", async () => {
    const req = new Request("http://localhost/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "0xABC" }),
    });
    const res = await app.fetch(req, makeEnv() as never);
    expect(res.status).toBe(400);
  });

  it("rejects report with invalid type", async () => {
    const req = new Request("http://localhost/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "0xABC", type: "invalid", message: "test" }),
    });
    const res = await app.fetch(req, makeEnv() as never);
    expect(res.status).toBe(400);
  });

  it("stores a suggestion and retrieves it via /reports/suggestions", async () => {
    const env = makeEnv();
    // Submit a suggestion
    const postReq = new Request("http://localhost/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "0xABC", type: "suggestion", message: "add batch sends" }),
    });
    const postRes = await app.fetch(postReq, env as never);
    expect(postRes.status).toBe(200);

    // Retrieve suggestions
    const getReq = new Request("http://localhost/reports/suggestions");
    const getRes = await app.fetch(getReq, env as never);
    expect(getRes.status).toBe(200);
    const body = await getRes.json() as { ok: boolean; suggestions: { message: string }[] };
    expect(body.ok).toBe(true);
    expect(body.suggestions.length).toBe(1);
    expect(body.suggestions[0].message).toBe("add batch sends");
  });
});
