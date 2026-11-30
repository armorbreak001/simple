/**
 * Tests for `onboard`'s sub-step mode (#84).
 *
 * `simple test --json` calls onboard() as step 1. In --json mode onboard's
 * succeed() does process.exit(0), which killed the whole test after onboard so
 * steps 2–8 never ran. onboard(args, { exit:false }) must run silently and
 * WITHOUT exiting; the default (exit:true) must still finalize via succeed().
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const FAKE_CREDS = {
  eoa: "0x1111111111111111111111111111111111111111",
  privateKey: "0xkey",
  smartAccount: "0x2222222222222222222222222222222222222222",
};

const succeed = vi.fn();
let walletExistsReturn: { eoa: string; smartAccount: string } | null = null;

vi.mock("../store.js", () => ({
  resolveStore: () => "/tmp/onboard-test",
  walletExists: () => walletExistsReturn,
  saveCredentials: () => ({ keychain: false }),
  isFileOnly: () => false,
  storageMode: () => "file",
}));

vi.mock("@s-i-m-p-l-e/agent", () => ({
  LIGHTHOUSE_URL: "https://api.test",
  generateWallet: async () => FAKE_CREDS,
}));

vi.mock("../output.js", () => ({
  succeed: (...args: unknown[]) => succeed(...args),
  fail: (_json: boolean, m: string) => { throw new Error(`FAIL: ${m}`); },
}));

let onboard: (args: string[], opts?: { exit?: boolean }) => Promise<void>;
let logSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  vi.clearAllMocks();
  walletExistsReturn = null;
  // Faucet funding call for the fresh-wallet path.
  globalThis.fetch = vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ ok: true, funded: "$0.01" }), { status: 200 })),
  ) as unknown as typeof fetch;
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  // If onboard ever calls process.exit, fail loudly instead of killing the test runner.
  exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code}) called`);
  }) as never);
  ({ onboard } = await import("./onboard.js"));
});

afterEach(() => {
  logSpy.mockRestore();
  exitSpy.mockRestore();
});

describe("onboard sub-step mode (#84)", () => {
  it("fresh wallet + --json + exit:false → silent, no succeed(), no process.exit", async () => {
    await expect(onboard(["--json"], { exit: false })).resolves.toBeUndefined();
    expect(succeed).not.toHaveBeenCalled(); // would have printed + exited
    expect(exitSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled(); // no stdout pollution of the caller's JSON
  });

  it("fresh wallet + --json (default) → finalizes via succeed(existing:false)", async () => {
    await onboard(["--json"]); // default exit:true
    expect(succeed).toHaveBeenCalledTimes(1);
    const [json, data] = succeed.mock.calls[0] as [boolean, Record<string, unknown>];
    expect(json).toBe(true);
    expect(data).toMatchObject({ existing: false, eoa: FAKE_CREDS.eoa });
  });

  it("existing wallet + --json + exit:false → silent, no succeed()", async () => {
    walletExistsReturn = { eoa: FAKE_CREDS.eoa, smartAccount: FAKE_CREDS.smartAccount };
    await expect(onboard(["--json"], { exit: false })).resolves.toBeUndefined();
    expect(succeed).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });
});
