import { describe, it, expect, vi, beforeEach } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAINS } from "./chains";

// Mock viem's createPublicClient so no real RPC calls are made
const mockReadContract = vi.fn();
vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: vi.fn(() => ({
      readContract: mockReadContract,
    })),
  };
});

// Mock permissionless accounts to avoid real RPC calls
vi.mock("permissionless/accounts", () => ({
  toSimpleSmartAccount: vi.fn(async (opts: { address: string }) => ({
    address: opts.address,
    type: "simple",
  })),
  toKernelSmartAccount: vi.fn(async () => ({
    address: "0x5dd7fa2901db94b083bfea8a73389d045cece70f",
    type: "kernel",
  })),
}));

describe("accounts", () => {
  const testPk = generatePrivateKey();
  const testOwner = privateKeyToAccount(testPk);
  const mockRadiusSa = "0x52b6ce2a3c8e9ba0080dea0e06c5ef1cfc4e7742";

  beforeEach(() => {
    vi.clearAllMocks();
    mockReadContract.mockResolvedValue(mockRadiusSa);
  });

  it("deriveAddresses queries the custom factory for Radius SA address", async () => {
    const { deriveAddresses } = await import("./accounts");
    const addrs = await deriveAddresses(testPk);

    expect(mockReadContract).toHaveBeenCalledWith({
      address: CHAINS.radius.simpleAccountFactory,
      abi: expect.any(Array),
      functionName: "getAddress",
      args: [testOwner.address, 0n],
    });
    expect(addrs.radius).toBe(mockRadiusSa);
    expect(addrs.eoa).toBe(testOwner.address);
  });

  it("deriveAddresses returns all three address types", async () => {
    const { deriveAddresses } = await import("./accounts");
    const addrs = await deriveAddresses(testPk);

    expect(addrs.radius).toMatch(/^0x[0-9a-f]{40}$/i);
    expect(addrs.base).toMatch(/^0x[0-9a-f]{40}$/i);
    expect(addrs.eoa).toMatch(/^0x[0-9a-f]{40}$/i);
  });

  it("getRadiusAccount uses custom factory and explicit address", async () => {
    const { getRadiusAccount } = await import("./accounts");
    const { toSimpleSmartAccount } = await import("permissionless/accounts");

    await getRadiusAccount(testPk);

    expect(mockReadContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: CHAINS.radius.simpleAccountFactory,
        functionName: "getAddress",
      }),
    );

    expect(toSimpleSmartAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        factoryAddress: CHAINS.radius.simpleAccountFactory,
        address: mockRadiusSa,
      }),
    );
  });

  it("uses salt 0 for factory address query", async () => {
    const { deriveAddresses } = await import("./accounts");
    await deriveAddresses(testPk);

    const call = mockReadContract.mock.calls[0][0];
    expect(call.args[1]).toBe(0n);
  });
});
