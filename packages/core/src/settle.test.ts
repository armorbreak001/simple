import { describe, it, expect, vi, beforeEach } from "vitest";
import { type Hex, erc20Abi } from "viem";
import { CHAINS } from "./chains";

const mockReadContract = vi.fn();
const mockGetGasPrice = vi.fn();
const mockSendUserOperation = vi.fn();
const mockBundlerRequest = vi.fn();

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: vi.fn(() => ({
      readContract: mockReadContract,
      getGasPrice: mockGetGasPrice,
    })),
    createWalletClient: vi.fn(() => ({})),
  };
});

vi.mock("viem/account-abstraction", () => ({
  createBundlerClient: vi.fn(() => ({
    sendUserOperation: mockSendUserOperation,
    request: mockBundlerRequest,
  })),
  createPaymasterClient: vi.fn(() => ({})),
}));

vi.mock("permissionless/accounts", () => ({
  toSimpleSmartAccount: vi.fn(async (opts: { address?: string }) => ({
    address: opts?.address ?? "0xmockSA",
    type: "simple",
  })),
  toKernelSmartAccount: vi.fn(async () => ({
    address: "0xmockKernel",
    type: "kernel",
  })),
}));

const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const BASE_ADDR = "0x5dd7fa2901db94b083bfea8a73389d045cece70f" as Hex;
const RADIUS_SA = "0x52b6ce2a3c8e9ba0080dea0e06c5ef1cfc4e7742" as Hex;

describe("settle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetGasPrice.mockResolvedValue(1000000n);
    mockSendUserOperation.mockResolvedValue("0xophash");
    mockBundlerRequest.mockResolvedValue({
      success: true,
      receipt: { transactionHash: "0xtxhash" },
    });
  });

  describe("getUnsettledBalance", () => {
    it("returns zero when no tokens have balance", async () => {
      mockReadContract.mockResolvedValue(0n);

      const { getUnsettledBalance } = await import("./settle");
      const result = await getUnsettledBalance(BASE_ADDR);

      expect(result.tokens).toHaveLength(0);
      expect(result.totalUsd).toBe("0.00");
    });

    it("normalizes 6-decimal USDC correctly", async () => {
      // USDC has 6 decimals — $1.50 = 1_500_000
      mockReadContract.mockImplementation(async ({ address }: { address: string }) => {
        if (address.toLowerCase() === CHAINS.base.usdc.address.toLowerCase()) {
          return 1_500_000n; // $1.50 in 6 decimals
        }
        return 0n;
      });

      const { getUnsettledBalance } = await import("./settle");
      const result = await getUnsettledBalance(BASE_ADDR);

      expect(result.tokens).toHaveLength(1);
      expect(result.tokens[0].symbol).toBe("USDC");
      expect(result.tokens[0].usdAmount).toBe("1.50");
    });

    it("normalizes 18-decimal SBC (Base) correctly", async () => {
      // SBC on Base has 18 decimals — $2.00 = 2_000_000_000_000_000_000
      mockReadContract.mockImplementation(async ({ address }: { address: string }) => {
        if (address.toLowerCase() === CHAINS.base.sbc.address.toLowerCase()) {
          return 2_000_000_000_000_000_000n; // $2.00 in 18 decimals
        }
        return 0n;
      });

      const { getUnsettledBalance } = await import("./settle");
      const result = await getUnsettledBalance(BASE_ADDR);

      expect(result.tokens).toHaveLength(1);
      expect(result.tokens[0].symbol).toBe("SBC");
      expect(result.tokens[0].usdAmount).toBe("2.00");
    });

    it("sums multiple token balances in totalUsd", async () => {
      mockReadContract.mockImplementation(async ({ address }: { address: string }) => {
        if (address.toLowerCase() === CHAINS.base.usdc.address.toLowerCase()) {
          return 1_000_000n; // $1.00 USDC (6 dec)
        }
        if (address.toLowerCase() === CHAINS.base.sbc.address.toLowerCase()) {
          return 500_000_000_000_000_000n; // $0.50 SBC (18 dec)
        }
        return 0n;
      });

      const { getUnsettledBalance } = await import("./settle");
      const result = await getUnsettledBalance(BASE_ADDR);

      expect(result.tokens).toHaveLength(2);
      expect(result.totalUsd).toBe("1.50");
    });
  });

  describe("consolidateEoaToSimpleAccount (EIP-3009)", () => {
    beforeEach(() => {
      // Mock balanceOf to return some SBC on Radius EOA
      mockReadContract.mockResolvedValue(1_500_000n); // $1.50
    });

    it("skips consolidation when EOA SBC balance is zero", async () => {
      mockReadContract.mockResolvedValue(0n);

      const { consolidateEoaToSimpleAccount } = await import("./settle");
      const result = await consolidateEoaToSimpleAccount(TEST_PK, RADIUS_SA, "https://relay.example.com");

      expect(result.ok).toBe(true);
      expect(result.amount).toBe("0.00");
      expect(mockSendUserOperation).not.toHaveBeenCalled();
    });

    it("requires relay URL for sponsored consolidation", async () => {
      const { consolidateEoaToSimpleAccount } = await import("./settle");
      const result = await consolidateEoaToSimpleAccount(TEST_PK, RADIUS_SA);

      expect(result.ok).toBe(false);
      expect(result.error).toContain("No relay URL");
    });

    it("submits a UserOp targeting SBC.transferWithAuthorization", async () => {
      const { consolidateEoaToSimpleAccount } = await import("./settle");
      await consolidateEoaToSimpleAccount(TEST_PK, RADIUS_SA, "https://relay.example.com");

      expect(mockSendUserOperation).toHaveBeenCalledOnce();
      const callArgs = mockSendUserOperation.mock.calls[0][0];

      // Should target the SBC contract
      expect(callArgs.calls[0].to).toBe(CHAINS.radius.sbc.address);

      // Data should start with transferWithAuthorization selector (0xe3ee160e)
      expect(callArgs.calls[0].data.toLowerCase().startsWith("0xe3ee160e")).toBe(true);
    });

    it("returns the correct USD amount in result", async () => {
      const { consolidateEoaToSimpleAccount } = await import("./settle");
      const result = await consolidateEoaToSimpleAccount(TEST_PK, RADIUS_SA, "https://relay.example.com");

      expect(result.ok).toBe(true);
      expect(result.amount).toBe("1.50");
    });
  });

  describe("checkSettleStatus", () => {
    it("returns done for claimed status", async () => {
      vi.stubGlobal("fetch", vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ status: "claimed" }),
        }),
      ));

      const { checkSettleStatus } = await import("./settle");
      const result = await checkSettleStatus("order-123");
      expect(result.status).toBe("done");

      vi.unstubAllGlobals();
    });

    it("returns error for refunded status", async () => {
      vi.stubGlobal("fetch", vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ status: "refunded" }),
        }),
      ));

      const { checkSettleStatus } = await import("./settle");
      const result = await checkSettleStatus("order-456");
      expect(result.status).toBe("error");

      vi.unstubAllGlobals();
    });

    it("returns pending when API is unreachable", async () => {
      vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("network error"))));

      const { checkSettleStatus } = await import("./settle");
      const result = await checkSettleStatus("order-789");
      expect(result.status).toBe("pending");

      vi.unstubAllGlobals();
    });
  });
});
