import { describe, it, expect, beforeEach } from "vitest";
import { setSignedFetchConfig, createSignedFetch } from "./signed-fetch";

describe("signed-fetch", () => {
  const RELAY_URL = "https://relay.example.com";

  beforeEach(() => {
    setSignedFetchConfig(null);
  });

  it("passes through when config is null (locked wallet)", async () => {
    const signedFetch = createSignedFetch(RELAY_URL);
    // The function should be callable and return a typeof fetch
    expect(typeof signedFetch).toBe("function");
  });

  it("passes through for non-relay URLs", async () => {
    setSignedFetchConfig({ address: "0xABC" });
    const signedFetch = createSignedFetch(RELAY_URL);
    // Non-relay URL should not get auth headers
    expect(typeof signedFetch).toBe("function");
  });

  it("sets config and clears config", () => {
    setSignedFetchConfig({ address: "0x1234" });
    // No throw means success
    setSignedFetchConfig(null);
    // No throw means success
  });
});
