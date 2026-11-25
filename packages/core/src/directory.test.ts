import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolveDirectoryAddress, isDirectoryAddress, DirectoryError, SIMPLE_DIRECTORY_URL } from "./directory";

const mockFetch = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isDirectoryAddress", () => {
  it("returns true for @username", () => {
    expect(isDirectoryAddress("@alice")).toBe(true);
  });

  it("returns true for user@domain", () => {
    expect(isDirectoryAddress("bob@gmail.com")).toBe(true);
  });

  it("returns false for 0x address", () => {
    expect(isDirectoryAddress("0x1234567890abcdef1234567890abcdef12345678")).toBe(false);
  });

  it("returns false for plain text", () => {
    expect(isDirectoryAddress("hello")).toBe(false);
  });
});

describe("resolveDirectoryAddress", () => {
  it("resolves @alice via our Worker", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        routes: [{ destination: "0xABCDEF1234567890ABCDEF1234567890ABCDEF12", transfer_type: "radius", value_type: "SBC" }],
        expires_at: 1700000600,
      }),
    });

    const result = await resolveDirectoryAddress("@alice");

    expect(mockFetch).toHaveBeenCalledWith(
      `${SIMPLE_DIRECTORY_URL}/resolve`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ address: "alice@simple" }),
      }),
    );
    expect(result.destination).toBe("0xABCDEF1234567890ABCDEF1234567890ABCDEF12");
    expect(result.chain).toBe("radius");
    expect(result.currency).toBe("SBC");
    expect(result.directoryAddress).toBe("@alice");
  });

  it("resolves bob@gmail.com via our Worker (for now)", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        routes: [{ destination: "0x1111111111111111111111111111111111111111", transfer_type: "radius", value_type: "SBC" }],
        expires_at: 1700000600,
      }),
    });

    const result = await resolveDirectoryAddress("bob@gmail.com");
    expect(result.destination).toBe("0x1111111111111111111111111111111111111111");
    expect(result.directoryAddress).toBe("bob@gmail.com");
  });

  it("throws NOT_FOUND for unknown username", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ detail: "ADDRESS_NOT_FOUND" }),
    });

    try {
      await resolveDirectoryAddress("@nobody");
      expect.unreachable("Should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(DirectoryError);
      expect((e as DirectoryError).code).toBe("NOT_FOUND");
      expect((e as DirectoryError).message).toBe("Username not found");
    }
  });

  it("throws NETWORK_ERROR on fetch failure", async () => {
    mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    try {
      await resolveDirectoryAddress("@alice");
      expect.unreachable("Should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(DirectoryError);
      expect((e as DirectoryError).code).toBe("NETWORK_ERROR");
    }
  });

  it("throws NO_ROUTES when contract has empty routes", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        routes: [],
        expires_at: 1700000600,
      }),
    });

    try {
      await resolveDirectoryAddress("@alice");
      expect.unreachable("Should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(DirectoryError);
      expect((e as DirectoryError).code).toBe("NO_ROUTES");
    }
  });

  it("lowercases @Username to @username", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        routes: [{ destination: "0xABCDEF1234567890ABCDEF1234567890ABCDEF12", transfer_type: "radius", value_type: "SBC" }],
        expires_at: 1700000600,
      }),
    });

    await resolveDirectoryAddress("@Alice");

    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ address: "alice@simple" }),
      }),
    );
  });
});
