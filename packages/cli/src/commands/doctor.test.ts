/**
 * Tests for `simple doctor` — keychain is informational, not a failure (#83).
 *
 * On headless/CI systems there is no OS keychain, but the encrypted file store
 * (wallet.json, 0600) works fine. doctor must report keychain-unavailable as a
 * passing/informational check and exit 0 when everything else is healthy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const PK = generatePrivateKey();
const CREDS = {
  eoa: privateKeyToAccount(PK).address,
  privateKey: PK,
  smartAccount: "0x2222222222222222222222222222222222222222" as `0x${string}`,
  chain: { id: 723487, rpc: "https://rpc.radiustech.xyz" },
  relay: "https://relay.superdupersimple.com/rpc/radius",
  factory: "0x7d8fB3E53d345601a02C3214e314f28668510b03" as `0x${string}`,
};

// Keychain unavailable (headless Linux / CI).
let keychainIsAvailable = false;
vi.mock("../keychain.js", () => ({
  keychainAvailable: () => keychainIsAvailable,
  keychainBackend: () => (keychainIsAvailable ? "macos-keychain" : "none"),
}));

vi.mock("../store.js", () => ({
  resolveStore: () => "/tmp/doctor-test",
  loadCredentials: () => CREDS,
  storageMode: () => "file (wallet.json)",
}));

function headerHas(init: RequestInit | undefined, name: string): boolean {
  try {
    return !!new Headers(init?.headers).get(name);
  } catch {
    return false;
  }
}

function routedFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const u = String(url);
  const j = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });
  // RPC: eth_chainId → 0xb0a1f = 723487
  if (u.includes("rpc.radiustech")) return Promise.resolve(j({ result: "0xb0a1f" }));
  // Relay: signed calls carry X-Simple-Signature → return entry points; unsigned → "Missing auth headers"
  if (u.includes("relay.superdupersimple")) {
    if (headerHas(init, "x-simple-signature")) {
      return Promise.resolve(j({ result: ["0xfA15FF1e8e3a66737fb161e4f9Fa8935daD7B04F"] }));
    }
    return Promise.resolve(j({ error: { message: "Missing auth headers" } }));
  }
  if (u.includes("/health")) return Promise.resolve(j({ ok: true, balance: "1000000", dripAmount: "10000" }));
  if (u.includes("/peers")) return Promise.resolve(j({ count: 3 }));
  if (u.includes("/balance/")) return Promise.resolve(j({ ok: true, balances: { sa: "8000", eoa: "2000" } }));
  return Promise.resolve(j({ ok: true }));
}

type DoctorFn = (args: string[]) => Promise<void>;
let doctor: DoctorFn;

beforeEach(async () => {
  keychainIsAvailable = false;
  globalThis.fetch = vi.fn(routedFetch) as never;
  ({ doctor } = await import("./doctor.js"));
});

afterEach(() => vi.restoreAllMocks());

async function run(args: string[]): Promise<{ exitCode: number | null; out: Record<string, unknown> }> {
  const logs: string[] = [];
  vi.spyOn(console, "log").mockImplementation((m?: unknown) => { logs.push(String(m)); });
  let exitCode: number | null = null;
  vi.spyOn(process, "exit").mockImplementation(((c?: number) => { exitCode = c ?? 0; throw new Error("EXIT:" + c); }) as never);
  try {
    await doctor(args);
  } catch (e) {
    if (!String((e as Error).message).startsWith("EXIT:")) throw e;
  }
  const jsonLine = logs.find((l) => l.startsWith("{"));
  return { exitCode, out: jsonLine ? JSON.parse(jsonLine) : {} };
}

describe("simple doctor — keychain is informational (#83)", () => {
  it("exits 0 on a healthy headless system even with no keychain", async () => {
    keychainIsAvailable = false;
    const { exitCode, out } = await run(["--json"]);
    const checks = out.checks as { name: string; ok: boolean; detail: string }[];
    const kc = checks.find((c) => c.name === "Keychain");
    expect(kc?.ok).toBe(true); // keychain-unavailable is NOT a failure
    expect(kc?.detail).toContain("file fallback");
    expect(out.ok).toBe(true);
    expect(exitCode).toBe(0);
  });

  it("still reports keychain when it IS available", async () => {
    keychainIsAvailable = true;
    const { exitCode, out } = await run(["--json"]);
    const checks = out.checks as { name: string; ok: boolean; detail: string }[];
    const kc = checks.find((c) => c.name === "Keychain");
    expect(kc?.ok).toBe(true);
    expect(kc?.detail).toContain("macos-keychain");
    expect(exitCode).toBe(0);
  });
});
