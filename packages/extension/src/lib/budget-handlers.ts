/**
 * Agent budget handlers — extracted from background.ts for testability.
 *
 * These handlers manage the escrow-based agent budget lifecycle:
 *   1. Fund: Send SBC from parent wallet to lighthouse escrow
 *   2. Get: Check current budget status from lighthouse
 *   3. Close: Reclaim remaining budget from escrow
 *
 * Dependencies are injected so the handlers can be tested without Chrome APIs.
 */
import type { Hex } from "viem";
import type { VaultCiphertext, DerivedKeys } from "@simple/core";

/** Injected dependencies for budget handlers */
export interface BudgetDeps {
  /** Get AES key from session storage */
  getAesKey: () => Promise<string | null>;
  /** Get vault ciphertext from local storage */
  getVault: () => Promise<VaultCiphertext | null>;
  /** Get addresses from local storage */
  getAddresses: () => Promise<{ eoa?: string; radius?: string } | null>;
  /** Get the agent sponsor address from local storage */
  getAgentSponsor: () => Promise<string | null>;
  /** Save agent sponsor to local storage */
  setAgentSponsor: (sponsor: string) => Promise<void>;
  /** Remove agent sponsor from local storage */
  removeAgentSponsor: () => Promise<void>;
  /** Save the short claim ID for the agent prompt */
  setClaimId: (id: string) => Promise<void>;
  /** Get the claim ID */
  getClaimId: () => Promise<string | null>;
  /** Decrypt the vault with the AES key */
  decryptVault: (vault: VaultCiphertext, aesKey: string) => Promise<string>;
  /** Derive keys from mnemonic */
  deriveKeys: (mnemonic: string) => DerivedKeys;
  /** Zero out keys after use */
  zeroKeys: (keys: DerivedKeys) => void;
  /** Send SBC tokens via relay */
  sendSbc: (
    privateKey: Hex,
    to: `0x${string}`,
    amountUsd: string,
    relayUrl: string,
  ) => Promise<string>;
  /** Sign a message with the wallet's private key */
  signMessage: (privateKey: Hex, message: string) => Promise<string>;
  /** Raw fetch (not signed) for lighthouse HTTP calls */
  fetch: typeof globalThis.fetch;
  /** Lighthouse base URL */
  lighthouseUrl: string;
  /** Relay URL for Radius chain */
  relayUrl: string;
}

export type FundResult = { ok: true } | { ok: false; error: string };

export type GetBudgetResult =
  | { hasBudget: false }
  | {
      hasBudget: true;
      budget: string;
      budgetRaw: string;
      agentsFunded: number;
      sponsor: string;
      claimId?: string;
    };

export type CloseResult = { ok: true; returned: string } | { ok: false; error: string };

/** The lighthouse funder smart account that holds pool funds */
const LIGHTHOUSE_FUNDER = "0x63f7A6D3Ae4f9Fe7769e8b306EE7b795A815D3C1" as const;

/** Fund agent budget — sends SBC from parent wallet to lighthouse escrow. */
export async function handleFundAgentBudget(
  amountUsd: string,
  deps: BudgetDeps,
): Promise<FundResult> {
  const aesKey = await deps.getAesKey();
  if (!aesKey) return { ok: false, error: "Wallet is locked" };

  const amount = parseFloat(amountUsd);
  if (!amount || amount <= 0) return { ok: false, error: "Invalid amount" };

  const vault = await deps.getVault();
  const addresses = await deps.getAddresses();
  if (!vault || !addresses?.radius) return { ok: false, error: "No wallet found" };

  const sponsor = addresses.radius as `0x${string}`;

  const { parseUnits } = await import("viem");
  const amountRaw = parseUnits(amountUsd, 6);

  const mnemonic = await deps.decryptVault(vault, aesKey);
  const keys = deps.deriveKeys(mnemonic);

  let signature: string;
  try {
    // Send SBC on-chain to lighthouse funder
    await deps.sendSbc(keys.evmPrivateKeyHex, LIGHTHOUSE_FUNDER, amountUsd, deps.relayUrl);

    // Sign authorization message — proves sponsor wallet owner approved this spending
    const authMessage = `Simple: Authorize agent spending\nAmount: ${amountRaw.toString()}\nSponsor: ${sponsor.toLowerCase()}`;
    signature = await deps.signMessage(keys.evmPrivateKeyHex, authMessage);
  } finally {
    deps.zeroKeys(keys);
  }

  const res = await deps.fetch(`${deps.lighthouseUrl}/escrow`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sponsor, amount: amountRaw.toString(), signature }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "(no body)");
    console.error("[budget] Escrow registration failed after SBC was sent on-chain.", {
      sponsor,
      amount: amountRaw.toString(),
      status: res.status,
      body: errBody,
    });

    // Auto-report so the team can reconcile the orphaned transfer
    deps.fetch(`${deps.lighthouseUrl}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agent: sponsor,
        type: "error",
        message: `Escrow registration failed after SBC sent. Status ${res.status}: ${errBody.slice(0, 200)}`,
        context: { sponsor, amount: amountRaw.toString(), endpoint: "/escrow", status: res.status },
      }),
    }).catch(() => {}); // best-effort, don't block on this

    return {
      ok: false,
      error: `SBC sent but escrow registration failed (${res.status}). Your funds are safe — the team has been notified and will reconcile. Sponsor: ${sponsor}`,
    };
  }

  // Capture the claim ID for the agent prompt
  const data = (await res.json()) as { ok: boolean; claimId?: string };

  await deps.setAgentSponsor(sponsor);
  if (data.claimId) {
    await deps.setClaimId(data.claimId);
  }
  return { ok: true };
}

/** Get the current agent budget state from the lighthouse. */
export async function handleGetAgentBudget(deps: BudgetDeps): Promise<GetBudgetResult> {
  const addresses = await deps.getAddresses();
  const agentSponsor = await deps.getAgentSponsor();
  const sponsor = agentSponsor || addresses?.radius;
  if (!sponsor) return { hasBudget: false };

  try {
    const res = await deps.fetch(`${deps.lighthouseUrl}/escrow/${sponsor}`);
    if (!res.ok) return { hasBudget: false };

    const data = (await res.json()) as {
      ok: boolean;
      budget: string;
      displayBudget: string;
      agentsFunded: number;
    };

    if (!data.ok || data.budget === "0") return { hasBudget: false };

    const claimId = await deps.getClaimId();

    return {
      hasBudget: true,
      budget: data.displayBudget.replace("$", ""),
      budgetRaw: data.budget,
      agentsFunded: data.agentsFunded,
      claimId: claimId ?? undefined,
      sponsor,
    };
  } catch {
    return { hasBudget: false };
  }
}

/** Close & Reclaim — return remaining escrow budget to parent SA. */
export async function handleCloseAgentBudget(deps: BudgetDeps): Promise<CloseResult> {
  const addresses = await deps.getAddresses();
  const agentSponsor = await deps.getAgentSponsor();
  const sponsor = agentSponsor || addresses?.radius;
  if (!sponsor) return { ok: false, error: "No budget found" };

  const res = await deps.fetch(`${deps.lighthouseUrl}/escrow/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sponsor }),
  });

  if (!res.ok) {
    return { ok: false, error: "Could not close escrow" };
  }

  const data = (await res.json()) as { ok: boolean; returned: string; displayReturned?: string };
  await deps.removeAgentSponsor();
  return {
    ok: true,
    returned: data.displayReturned ?? `$${(Number(data.returned) / 1e6).toFixed(2)}`,
  };
}
