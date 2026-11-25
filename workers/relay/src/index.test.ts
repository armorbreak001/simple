import { describe, it, expect, beforeAll } from "vitest";
import app from "./index";

const TEST_ADDRESS = "0x1234567890123456789012345678901234567890";

// Test helper: make a request to the Hono app
async function req(
  path: string,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    env?: Record<string, string>;
    /** Set to true to include signed auth headers */
    signed?: boolean;
  } = {},
) {
  const method = opts.method ?? "GET";
  const url = `http://localhost${path}`;
  const headers: Record<string, string> = {
    ...(opts.headers ?? {}),
  };
  if (opts.body) {
    headers["Content-Type"] = "application/json";
  }
  // Add auth headers for signed requests
  if (opts.signed !== false && method === "POST" && path.startsWith("/rpc/")) {
    const ts = Date.now().toString();
    headers["X-Simple-Address"] = headers["X-Simple-Address"] ?? TEST_ADDRESS;
    headers["X-Simple-Timestamp"] = headers["X-Simple-Timestamp"] ?? ts;
    headers["X-Simple-Signature"] = headers["X-Simple-Signature"] ?? `${TEST_ADDRESS}:${ts}`;
  }

  const request = new Request(url, {
    method,
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });

  const env = {
    SBC_API_KEY: "test-key",
    SBC_SWAP_KEY: "test-swap-key",
    RADIUS_RPC: "https://rpc.radiustech.xyz",
    AA_BASE_URL: "https://api.aa.stablecoin.xyz/rpc/v1",
    ALLOWED_EXTENSION_IDS: "test-extension-id-123",
    ALLOW_LOCALHOST: "true",
    ...(opts.env ?? {}),
  };

  return app.fetch(request, env);
}

describe("relay", () => {
  describe("CORS", () => {
    it("allows pinned extension origin", async () => {
      const res = await req("/health", {
        headers: { Origin: "chrome-extension://test-extension-id-123" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("chrome-extension://test-extension-id-123");
    });

    it("rejects unknown extension origin", async () => {
      const res = await req("/health", {
        headers: { Origin: "chrome-extension://malicious-extension-id" },
      });
      expect(res.headers.get("access-control-allow-origin")).not.toBe("chrome-extension://malicious-extension-id");
    });

    it("allows localhost when ALLOW_LOCALHOST is true", async () => {
      const res = await req("/health", {
        headers: { Origin: "http://localhost:3000" },
      });
      expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    });

    it("rejects localhost when ALLOW_LOCALHOST is not set", async () => {
      const res = await req("/health", {
        headers: { Origin: "http://localhost:3000" },
        env: { ALLOW_LOCALHOST: "" },
      });
      expect(res.headers.get("access-control-allow-origin")).not.toBe("http://localhost:3000");
    });
  });

  describe("method allowlist", () => {
    it("rejects disallowed JSON-RPC methods", async () => {
      const res = await req("/rpc/radius", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: { jsonrpc: "2.0", method: "eth_getBalance", params: [], id: 1 },
      });
      expect(res.status).toBe(403);
      const json = await res.json() as { error?: { message?: string } };
      expect(json.error?.message).toBe("Method not allowed");
    });

    it("rejects unknown chain", async () => {
      const res = await req("/rpc/ethereum", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: { jsonrpc: "2.0", method: "eth_supportedEntryPoints", params: [], id: 1 },
      });
      expect(res.status).toBe(400);
    });
  });

  describe("calldata validation", () => {
    it("rejects UserOp with unknown selector", async () => {
      // SimpleAccount.execute with an unknown inner selector
      const badCallData =
        "0xb61d27f6" + // execute selector
        "00000000000000000000000033ad9e4bd16b69b5bfded37d8b5d9ff9aba014fb" + // dest = SBC
        "0000000000000000000000000000000000000000000000000000000000000000" + // value = 0
        "0000000000000000000000000000000000000000000000000000000000000060" + // offset
        "0000000000000000000000000000000000000000000000000000000000000024" + // length = 36
        "deadbeef" + // unknown selector
        "0000000000000000000000000000000000000000000000000000000000000001"; // random data

      const res = await req("/rpc/radius", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: {
          jsonrpc: "2.0",
          method: "eth_sendUserOperation",
          params: [{ callData: badCallData }, "0x0"],
          id: 1,
        },
      });
      expect(res.status).toBe(403);
    });

    it("allows transfer on SBC token", async () => {
      // SimpleAccount.execute with transfer selector on SBC
      const callData =
        "0xb61d27f6" + // execute selector
        "00000000000000000000000033ad9e4bd16b69b5bfded37d8b5d9ff9aba014fb" + // dest = SBC
        "0000000000000000000000000000000000000000000000000000000000000000" + // value = 0
        "0000000000000000000000000000000000000000000000000000000000000060" + // offset
        "0000000000000000000000000000000000000000000000000000000000000044" + // length = 68
        "a9059cbb" + // transfer selector
        "000000000000000000000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + // to
        "0000000000000000000000000000000000000000000000000000000000000001"; // amount

      // This will try to fetch the upstream (which will fail in test),
      // but validation should pass. We test by ensuring it doesn't return 403.
      const res = await req("/rpc/radius", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: {
          jsonrpc: "2.0",
          method: "eth_sendUserOperation",
          params: [{ callData }, "0x0"],
          id: 1,
        },
      });
      // If calldata is valid, it proceeds to proxy (which may fail in test env)
      // The key assertion: it did NOT return 403 "Only SBC transfers"
      expect(res.status).not.toBe(403);
    });

    it("allows transferWithAuthorization (EIP-3009) on SBC", async () => {
      // SimpleAccount.execute with transferWithAuthorization selector
      const callData =
        "0xb61d27f6" + // execute selector
        "00000000000000000000000033ad9e4bd16b69b5bfded37d8b5d9ff9aba014fb" + // dest = SBC
        "0000000000000000000000000000000000000000000000000000000000000000" + // value = 0
        "0000000000000000000000000000000000000000000000000000000000000060" + // offset
        "0000000000000000000000000000000000000000000000000000000000000044" + // length = 68
        "e3ee160e" + // transferWithAuthorization selector
        "000000000000000000000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + // from
        "0000000000000000000000000000000000000000000000000000000000000001"; // data

      const res = await req("/rpc/radius", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: {
          jsonrpc: "2.0",
          method: "eth_sendUserOperation",
          params: [{ callData }, "0x0"],
          id: 1,
        },
      });
      expect(res.status).not.toBe(403);
    });

    it("allows SimpleAccount executeBatch with permit + escrow.open on Base", async () => {
      // executeBatch(address[], uint256[], bytes[]) — correct ABI encoding
      // 2 calls: USDC.permit() + escrow.open()
      const callData =
        "0x47e1da2a" +
        // HEAD: offsets to 3 dynamic arrays
        "0000000000000000000000000000000000000000000000000000000000000060" + // dest at byte 96
        "00000000000000000000000000000000000000000000000000000000000000c0" + // values at byte 192
        "0000000000000000000000000000000000000000000000000000000000000120" + // funcs at byte 288
        // DEST ARRAY (byte 96)
        "0000000000000000000000000000000000000000000000000000000000000002" + // length=2
        "000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913" + // USDC
        "0000000000000000000000004f0c8045479dd9163977f3511c11a13d0dd666da" + // escrow
        // VALUES ARRAY (byte 192)
        "0000000000000000000000000000000000000000000000000000000000000002" + // length=2
        "0000000000000000000000000000000000000000000000000000000000000000" + // 0
        "0000000000000000000000000000000000000000000000000000000000000000" + // 0
        // FUNCS ARRAY (byte 288): length + 2 offsets + 2 data blobs
        "0000000000000000000000000000000000000000000000000000000000000002" + // length=2
        "0000000000000000000000000000000000000000000000000000000000000040" + // func[0] at +64
        "0000000000000000000000000000000000000000000000000000000000000080" + // func[1] at +128
        // FUNC[0]: permit (4 bytes)
        "0000000000000000000000000000000000000000000000000000000000000004" +
        "d505accf00000000000000000000000000000000000000000000000000000000" +
        // FUNC[1]: escrow.open (4 bytes)
        "0000000000000000000000000000000000000000000000000000000000000004" +
        "d0955fe200000000000000000000000000000000000000000000000000000000";

      const res = await req("/rpc/base", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: {
          jsonrpc: "2.0",
          method: "eth_sendUserOperation",
          params: [{ callData }, "0x0"],
          id: 1,
        },
      });
      expect(res.status).not.toBe(403);
    });

    it("rejects escrow.open on unknown escrow address", async () => {
      // SingleAccount execute with unknown target + escrow.open selector
      const callData =
        "0xb61d27f6" +
        "000000000000000000000000deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" + // fake escrow
        "0000000000000000000000000000000000000000000000000000000000000000" +
        "0000000000000000000000000000000000000000000000000000000000000060" +
        "0000000000000000000000000000000000000000000000000000000000000004" +
        "d0955fe200000000000000000000000000000000000000000000000000000000";

      const res = await req("/rpc/base", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: {
          jsonrpc: "2.0",
          method: "eth_sendUserOperation",
          params: [{ callData }, "0x0"],
          id: 1,
        },
      });
      expect(res.status).toBe(403);
    });

    it("allows permit on USDC (Base)", async () => {
      const callData =
        "0xb61d27f6" +
        "000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913" + // dest = USDC
        "0000000000000000000000000000000000000000000000000000000000000000" +
        "0000000000000000000000000000000000000000000000000000000000000060" +
        "0000000000000000000000000000000000000000000000000000000000000044" +
        "d505accf" + // permit selector
        "000000000000000000000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" +
        "0000000000000000000000000000000000000000000000000000000000000001";

      const res = await req("/rpc/base", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: {
          jsonrpc: "2.0",
          method: "eth_sendUserOperation",
          params: [{ callData }, "0x0"],
          id: 1,
        },
      });
      expect(res.status).not.toBe(403);
    });

    it("rejects transfer on non-allowed token", async () => {
      const callData =
        "0xb61d27f6" + // execute selector
        "000000000000000000000000deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" + // dest = unknown token
        "0000000000000000000000000000000000000000000000000000000000000000" + // value = 0
        "0000000000000000000000000000000000000000000000000000000000000060" + // offset
        "0000000000000000000000000000000000000000000000000000000000000044" + // length = 68
        "a9059cbb" + // transfer selector
        "000000000000000000000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" + // to
        "0000000000000000000000000000000000000000000000000000000000000001"; // amount

      const res = await req("/rpc/radius", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: {
          jsonrpc: "2.0",
          method: "eth_sendUserOperation",
          params: [{ callData }, "0x0"],
          id: 1,
        },
      });
      expect(res.status).toBe(403);
    });
  });

  describe("health", () => {
    it("basic health returns 200", async () => {
      const res = await req("/health");
      expect(res.status).toBe(200);
      const json = await res.json() as { ok: boolean };
      expect(json.ok).toBe(true);
    });

    it("paymaster health returns 503 when upstream is unreachable", async () => {
      const res = await req("/health/paymaster", {
        env: { AA_BASE_URL: "https://definitely-not-reachable.invalid" },
      });
      expect(res.status).toBe(503);
    });
  });

  describe("request authentication", () => {
    it("rejects RPC requests without auth headers", async () => {
      const res = await req("/rpc/radius", {
        method: "POST",
        headers: { Origin: "chrome-extension://test-extension-id-123" },
        body: { jsonrpc: "2.0", method: "eth_supportedEntryPoints", params: [], id: 1 },
        signed: false,
      });
      expect(res.status).toBe(401);
    });

    it("rejects RPC requests with expired timestamp", async () => {
      const expiredTs = (Date.now() - 120_000).toString(); // 2 minutes ago
      const res = await req("/rpc/radius", {
        method: "POST",
        headers: {
          Origin: "chrome-extension://test-extension-id-123",
          "X-Simple-Address": TEST_ADDRESS,
          "X-Simple-Timestamp": expiredTs,
          "X-Simple-Signature": `${TEST_ADDRESS}:${expiredTs}`,
        },
        body: { jsonrpc: "2.0", method: "eth_supportedEntryPoints", params: [], id: 1 },
        signed: false,
      });
      expect(res.status).toBe(401);
      const json = await res.json() as { error?: { message?: string } };
      expect(json.error?.message).toContain("expired");
    });

    it("accepts RPC requests with valid auth headers", async () => {
      const ts = Date.now().toString();
      const res = await req("/rpc/radius", {
        method: "POST",
        headers: {
          Origin: "chrome-extension://test-extension-id-123",
          "x-simple-address": TEST_ADDRESS,
          "x-simple-timestamp": ts,
          "x-simple-signature": `${TEST_ADDRESS}:${ts}`,
        },
        body: { jsonrpc: "2.0", method: "eth_supportedEntryPoints", params: [], id: 1 },
        signed: false,
      });
      const json = await res.json() as { error?: unknown };
      // Auth passed → request reached the upstream proxy (which returns its own error with test API key).
      // Our middleware returns { code: -32000, message: "Missing auth headers" | "Timestamp expired..." }
      // while upstream returns { "error": "Invalid API key" }. If we see the upstream error, auth passed.
      const errorMsg = typeof json.error === "string" ? json.error : (json.error as { message?: string })?.message ?? "";
      expect(errorMsg).not.toContain("Missing auth headers");
      expect(errorMsg).not.toContain("Timestamp expired");
    });
  });

  describe("activity proxy", () => {
    it("rejects invalid transfer type", async () => {
      const res = await req("/activity/ethereum/0x0000000000000000000000000000000000000001", {
        headers: { Origin: "chrome-extension://test-extension-id-123" },
      });
      expect(res.status).toBe(400);
    });

    it("rejects invalid address format", async () => {
      const res = await req("/activity/radius/not-an-address", {
        headers: { Origin: "chrome-extension://test-extension-id-123" },
      });
      expect(res.status).toBe(400);
    });
  });
});
