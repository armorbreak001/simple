/**
 * MV3 background service worker for Simple.
 *
 * Key architecture (from BRAIN.md research):
 * - Vault ciphertext in chrome.storage.local (persists)
 * - AES key in chrome.storage.session with TRUSTED_CONTEXTS (memory-only)
 * - Private keys exist only during signing, zeroed after
 * - Balance read from storage instantly on popup open (MetaMask pattern)
 * - Persist state before resolving any action (MetaMask PR #15978 lesson)
 */
import { defineBackground } from "wxt/sandbox";
import {
  createMnemonic,
  isValidMnemonic,
  deriveKeys,
  zeroKeys,
  encryptVault,
  decryptVault,
  decryptVaultWithKey,
  deriveAddresses,
  getDisplayBalance,
  getActivity,
  setActivityProxyUrl,
  consolidateEoaToSimpleAccount,
  checkSettleStatus,
  sendSbc,
  isLegacyPasswordLength,
  canAttempt,
  recordFailure,
  recordSuccess,
  EMPTY_LOCKOUT,
  setSignedFetchConfig,
  createSignedFetch,
  type VaultCiphertext,
  type DerivedKeys,
  type LockoutState,
} from "@simple/core";

// The relay Worker URL — proxies to the AA paymaster/bundler, keeps API keys server-side.
const RELAY_URL = "https://simple-relay.brale-net.workers.dev";
const RELAY_URL_RADIUS = `${RELAY_URL}/rpc/radius`;

const AUTO_LOCK_MS = 5 * 60 * 1000; // 5 minutes
const AUTO_LOCK_ALARM = "simple-auto-lock";

// Patch globalThis.fetch so viem's http() transports get auth headers on relay requests.
// Pass the original fetch to avoid infinite recursion.
const _originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = createSignedFetch(RELAY_URL, _originalFetch);

export default defineBackground(() => {
  console.log("[Simple] Background service worker started");

  // Activity fetches go directly to Brale (CORS: Access-Control-Allow-Origin: *)

  // Set session storage access level on install
  chrome.runtime.onInstalled.addListener(() => {
    chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  });

  // ── Auto-lock via chrome.alarms ──
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === AUTO_LOCK_ALARM) {
      handleLock();
    }
  });

  // ── Message handler ──
  chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, _sender: unknown, sendResponse: (r: unknown) => void) => {
    switch (msg.type) {
      case "CREATE_WALLET":
        handleCreateWallet(msg.password as string).then(sendResponse).catch((e: Error) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;

      case "IMPORT_WALLET":
        handleImportWallet(msg.mnemonic as string, msg.password as string).then(sendResponse).catch((e: Error) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;

      case "UNLOCK":
        handleUnlock(msg.password as string).then(sendResponse).catch((e: Error) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;

      case "SEND":
        handleSend(msg.to as string, msg.amount as string).then(sendResponse).catch((e: Error) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;

      case "GET_STATE":
        handleGetState().then(sendResponse);
        return true;

      case "LOCK":
        handleLock().then(sendResponse);
        return true;

      case "REFRESH_BALANCE":
        pollBalance();
        pollActivity();
        return false;

      case "GET_ACTIVITY":
        handleGetActivity().then(sendResponse);
        return true;

      case "ACTIVITY":
        resetAutoLockTimer();
        return false;

      case "ADD_ACCOUNT":
        handleAddAccount().then(sendResponse).catch((e: Error) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;

      case "SWITCH_ACCOUNT":
        handleSwitchAccount(msg.index as number).then(sendResponse).catch((e: Error) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;

      case "UPGRADE_PASSWORD":
        handleUpgradePassword(msg.oldPassword as string, msg.newPassword as string).then(sendResponse).catch((e: Error) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;
    }
  });

  // ── Balance + activity + auto-settle polling ──
  setInterval(pollBalance, 15_000);
  setInterval(pollActivity, 60_000);
  setInterval(tryAutoSettle, 20_000);
  // Repair stale addresses first (needs aesKey in session, may be a no-op
  // if wallet is locked), then start polling
  repairAddresses().then(() => {
    pollBalance();
    pollActivity();
    setTimeout(tryAutoSettle, 5_000);
  });
});

// ── Repair: fix stale or wrong addresses from older code versions ──
async function repairAddresses() {
  try {
    const { addresses } = await chrome.storage.local.get("addresses");
    if (!addresses) return;

    let changed = false;

    // Remove legacy solana field if present
    if ("solana" in addresses) {
      delete addresses.solana;
      changed = true;
      console.warn("[Simple] Repaired: removed legacy Solana address");
    }

    // Re-derive Radius SA address from the on-chain factory.
    // The permissionless default factory has no code on Radius — only the
    // custom factory (0x7d8fB3E5...) exists. Wallets created with old code
    // may have stored the wrong SA address. Query the factory to verify.
    if (addresses.eoa) {
      const { aesKey } = await chrome.storage.session.get("aesKey");
      if (aesKey) {
        try {
          const { vault } = (await chrome.storage.local.get("vault")) as { vault: VaultCiphertext };
          const mnemonic = await decryptVaultWithKey(vault, aesKey);
          const keys = deriveKeys(mnemonic);
          try {
            const correct = await deriveAddresses(keys.evmPrivateKeyHex);
            if (correct.radius.toLowerCase() !== addresses.radius?.toLowerCase()) {
              console.warn(`[Simple] Repaired: Radius SA ${addresses.radius} → ${correct.radius}`);
              addresses.radius = correct.radius;
              changed = true;
            }
            if (correct.eoa.toLowerCase() !== addresses.eoa?.toLowerCase()) {
              addresses.eoa = correct.eoa;
              changed = true;
            }
          } finally {
            zeroKeys(keys);
          }
        } catch (e) {
          console.warn("[Simple] Radius address repair skipped:", (e as Error).message?.slice(0, 100));
        }
      }
    }

    if (changed) {
      await chrome.storage.local.set({ addresses });
    }
  } catch (e) {
    console.warn("[Simple] Address repair failed:", e);
  }
}

// ── Auto-lock timer ──
function resetAutoLockTimer() {
  chrome.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: AUTO_LOCK_MS / 60_000 });
}

// ── Lockout helpers ──
async function getLockout(): Promise<LockoutState> {
  const { lockout } = await chrome.storage.local.get("lockout");
  return lockout ?? { ...EMPTY_LOCKOUT };
}
async function setLockout(state: LockoutState) {
  await chrome.storage.local.set({ lockout: state });
}

// ── CREATE_WALLET ──
async function handleCreateWallet(password: string) {
  if (!password || password.length < 12) {
    return { ok: false, error: "Password must be at least 12 characters" };
  }

  const { vault: existing } = await chrome.storage.local.get("vault");
  if (existing && typeof existing.ct === "string") {
    return { ok: false, error: "Wallet already exists" };
  }

  const mnemonic = createMnemonic();
  const keys = deriveKeys(mnemonic);

  try {
    const addresses = await deriveAddresses(keys.evmPrivateKeyHex);
    const { vault, aesKeyExported } = await encryptVault(mnemonic, password);

    await chrome.storage.local.set({
      vault,
      accounts: [{ index: 0, addresses }],
      activeIndex: 0,
      addresses,
      balance: "0.00",
    });

    await chrome.storage.session.set({ aesKey: aesKeyExported });
    setSignedFetchConfig({ address: addresses.radius });
    resetAutoLockTimer();

    pollBalance();
    pollActivity();
    tryAutoSettle();

    return { ok: true, mnemonic, addresses };
  } finally {
    zeroKeys(keys);
  }
}

// ── IMPORT_WALLET ──
async function handleImportWallet(mnemonic: string, password: string) {
  if (!password || password.length < 12) {
    return { ok: false, error: "Password must be at least 12 characters" };
  }
  if (!mnemonic || !isValidMnemonic(mnemonic.trim())) {
    return { ok: false, error: "Invalid recovery phrase" };
  }

  const { vault: existing } = await chrome.storage.local.get("vault");
  if (existing && typeof existing.ct === "string") {
    return { ok: false, error: "Wallet already exists" };
  }

  const trimmed = mnemonic.trim();
  const keys = deriveKeys(trimmed);

  try {
    const addresses = await deriveAddresses(keys.evmPrivateKeyHex);
    const { vault, aesKeyExported } = await encryptVault(trimmed, password);

    await chrome.storage.local.set({
      vault,
      accounts: [{ index: 0, addresses }],
      activeIndex: 0,
      addresses,
      balance: "0.00",
    });

    await chrome.storage.session.set({ aesKey: aesKeyExported });
    setSignedFetchConfig({ address: addresses.radius });
    resetAutoLockTimer();

    pollBalance();
    pollActivity();
    tryAutoSettle();

    return { ok: true, addresses };
  } finally {
    zeroKeys(keys);
  }
}

// ── UNLOCK (with brute-force protection) ──
async function handleUnlock(password: string) {
  const { vault } = (await chrome.storage.local.get("vault")) as {
    vault?: VaultCiphertext;
  };
  if (!vault) return { ok: false, error: "No wallet found" };

  // Check lockout state
  const lockout = await getLockout();
  const decision = canAttempt(lockout, Date.now());

  if (decision.wipe) {
    await chrome.storage.local.remove(["vault", "balance", "addresses", "accounts", "activeIndex", "activity", "settling", "pendingSettle", "pendingSend", "lockout"]);
    await chrome.storage.session.remove("aesKey");
    setSignedFetchConfig(null);
    return { ok: false, error: "Too many failed attempts. Wallet wiped for security." };
  }

  if (!decision.allowed) {
    const secs = Math.ceil((decision.retryAfterMs ?? 0) / 1000);
    return { ok: false, error: `Too many attempts. Try again in ${secs}s.` };
  }

  try {
    const { aesKeyExported } = await decryptVault(vault, password);
    await chrome.storage.session.set({ aesKey: aesKeyExported });
    await setLockout(recordSuccess());
    resetAutoLockTimer();

    // Repair stale addresses (e.g. wrong factory from older code), then poll
    await repairAddresses();

    // Set signed fetch config with the (now-repaired) address
    const { addresses } = await chrome.storage.local.get("addresses");
    if (addresses?.radius) {
      setSignedFetchConfig({ address: addresses.radius });
    }

    pollBalance();
    pollActivity();
    tryAutoSettle();

    const needsUpgrade = isLegacyPasswordLength(password);
    return { ok: true, passwordUpgradeRequired: needsUpgrade };
  } catch {
    const newLockout = recordFailure(lockout, Date.now());
    await setLockout(newLockout);

    if (newLockout.fails >= 10) {
      await chrome.storage.local.remove(["vault", "balance", "addresses", "accounts", "activeIndex", "activity", "settling", "pendingSettle", "pendingSend", "lockout"]);
      await chrome.storage.session.remove("aesKey");
      setSignedFetchConfig(null);
      return { ok: false, error: "Too many failed attempts. Wallet wiped for security." };
    }

    return { ok: false, error: "Wrong password" };
  }
}

// ── LOCK ──
async function handleLock() {
  await chrome.storage.session.remove("aesKey");
  setSignedFetchConfig(null);
  chrome.alarms.clear(AUTO_LOCK_ALARM);
  return { ok: true };
}

// ── GET_STATE ──
async function handleGetState() {
  const { vault, balance, addresses, accounts, activeIndex, activity, settling, pendingSend } = await chrome.storage.local.get([
    "vault",
    "balance",
    "addresses",
    "accounts",
    "activeIndex",
    "activity",
    "settling",
    "pendingSend",
  ]);

  const validVault = vault && typeof vault.ct === "string";
  if (vault && !validVault) {
    await chrome.storage.local.remove(["vault", "balance", "addresses", "accounts", "activeIndex"]);
  }

  const { aesKey } = await chrome.storage.session.get("aesKey");
  return {
    hasWallet: !!validVault,
    isUnlocked: !!aesKey,
    balance: validVault ? (balance ?? "0.00") : "0.00",
    addresses: validVault ? (addresses ?? null) : null,
    accounts: validVault ? (accounts ?? []) : [],
    activeIndex: validVault ? (activeIndex ?? 0) : 0,
    activity: validVault ? (activity ?? []) : [],
    settling: validVault ? (settling ?? null) : null,
    pendingSend: validVault ? (pendingSend ?? null) : null,
  };
}

// ── GET_ACTIVITY ──
async function handleGetActivity() {
  const { activity } = await chrome.storage.local.get("activity");
  return { ok: true, activity: activity ?? [] };
}

// ── ADD_ACCOUNT ──
async function handleAddAccount() {
  const { aesKey } = await chrome.storage.session.get("aesKey");
  if (!aesKey) return { ok: false, error: "Wallet is locked" };

  const { vault, accounts } = (await chrome.storage.local.get(["vault", "accounts"])) as {
    vault: VaultCiphertext;
    accounts?: { index: number; addresses: unknown }[];
  };
  const mnemonic = await decryptVaultWithKey(vault, aesKey);
  const existing = accounts ?? [];
  const nextIndex = existing.length > 0 ? Math.max(...existing.map((a) => a.index)) + 1 : 1;

  const keys = deriveKeys(mnemonic, nextIndex);
  try {
    const addresses = await deriveAddresses(keys.evmPrivateKeyHex);
    const updated = [...existing, { index: nextIndex, addresses }];
    await chrome.storage.local.set({
      accounts: updated,
      activeIndex: nextIndex,
      addresses,
    });
    pollBalance();
    return { ok: true, index: nextIndex, addresses };
  } finally {
    zeroKeys(keys);
  }
}

// ── SWITCH_ACCOUNT ──
async function handleSwitchAccount(index: number) {
  const { accounts } = (await chrome.storage.local.get("accounts")) as {
    accounts?: { index: number; addresses: unknown }[];
  };
  const account = (accounts ?? []).find((a) => a.index === index);
  if (!account) return { ok: false, error: "Account not found" };

  await chrome.storage.local.set({ activeIndex: index, addresses: account.addresses });
  consolidationSkippedForAddress = null; // Reset on account switch
  baseSettleSkippedForAddress = null;
  pollBalance();
  pollActivity();
  return { ok: true };
}

// ── UPGRADE_PASSWORD ──
async function handleUpgradePassword(oldPassword: string, newPassword: string) {
  if (!newPassword || newPassword.length < 12) {
    return { ok: false, error: "New password must be at least 12 characters" };
  }

  const { vault } = (await chrome.storage.local.get("vault")) as {
    vault?: VaultCiphertext;
  };
  if (!vault) return { ok: false, error: "No wallet found" };

  const { mnemonic } = await decryptVault(vault, oldPassword);
  const { vault: newVault, aesKeyExported } = await encryptVault(mnemonic, newPassword);

  await chrome.storage.local.set({ vault: newVault });
  await chrome.storage.session.set({ aesKey: aesKeyExported });

  return { ok: true };
}

// ── SEND ──
async function handleSend(to: string, amount: string) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) {
    return { ok: false, error: "Invalid recipient address" };
  }

  // Block send if there's a pending UserOp
  const { pendingSend } = await chrome.storage.local.get("pendingSend");
  if (pendingSend?.userOpHash) {
    return { ok: false, error: "A send is already pending" };
  }

  const { aesKey } = await chrome.storage.session.get("aesKey");
  if (!aesKey) return { ok: false, error: "Wallet is locked" };

  const { vault } = (await chrome.storage.local.get("vault")) as {
    vault: VaultCiphertext;
  };
  const mnemonic = await decryptVaultWithKey(vault, aesKey);
  const keys = deriveKeys(mnemonic);

  try {
    const result = await sendSbc(
      keys.evmPrivateKeyHex,
      to as `0x${string}`,
      amount,
      RELAY_URL_RADIUS,
    );

    // Track pending sends
    if (!result.success && result.userOpHash) {
      await chrome.storage.local.set({ pendingSend: { userOpHash: result.userOpHash, to, amount, ts: Date.now() } });
    } else {
      await chrome.storage.local.remove("pendingSend");
    }

    pollBalance();

    return { ok: true, ...result };
  } finally {
    zeroKeys(keys);
  }
}

// ── Balance polling ──
async function pollBalance() {
  try {
    const { addresses } = await chrome.storage.local.get("addresses");
    if (!addresses?.radius) return;

    const balance = await getDisplayBalance(addresses.radius);
    await chrome.storage.local.set({ balance });
  } catch (e) {
    console.warn("[Simple] Balance poll failed:", e);
  }
}

// ── Activity polling ──
async function pollActivity() {
  try {
    const { addresses, activity: cachedActivity } = await chrome.storage.local.get([
      "addresses",
      "activity",
    ]);
    if (!addresses?.radius) return;

    const items = await getActivity(
      addresses.radius,
      addresses.eoa,
      cachedActivity ?? [],
    );
    await chrome.storage.local.set({ activity: items });
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    console.warn("[Simple] Activity poll failed:", err);
    // Error already logged above
  }
}

// ── Auto-settle ──
let settleInProgress = false;
// Track consolidation failures to avoid retrying every 20s when EIP-3009 isn't supported.
// Resets on account switch or new deposits.
let consolidationSkippedForAddress: string | null = null;
let baseSettleSkippedForAddress: string | null = null;

async function setSettling(status: string | null) {
  if (status) {
    await chrome.storage.local.set({ settling: status });
  } else {
    await chrome.storage.local.remove("settling");
  }
}

async function getKeys(aesKey: JsonWebKey): Promise<DerivedKeys> {
  const { vault } = (await chrome.storage.local.get("vault")) as { vault: VaultCiphertext };
  const mnemonic = await decryptVaultWithKey(vault, aesKey);
  return deriveKeys(mnemonic);
}

async function tryAutoSettle() {
  if (settleInProgress) return;
  settleInProgress = true;

  try {
    const { addresses } = await chrome.storage.local.get("addresses");
    if (!addresses?.base || !addresses?.radius) return;

    const { aesKey } = await chrome.storage.session.get("aesKey");
    if (!aesKey) return;

    // Check pending cross-chain settle orders
    const { pendingSettle } = await chrome.storage.local.get("pendingSettle");
    if (pendingSettle?.orderId) {
      try {
        const status = await checkSettleStatus(pendingSettle.orderId);
        console.log("[Simple] Settle status:", status.status, status.message);
        if (status.status === "done") {
          await chrome.storage.local.remove("pendingSettle");
          pollBalance();
          pollActivity();
        } else if (status.status === "error") {
          console.warn("[Simple] Settle failed:", status.message);
          await chrome.storage.local.remove("pendingSettle");
        }
        if (status.status === "settling" || status.status === "pending") {
          await setSettling("processing");
          return;
        }
      } catch (e) {
        console.warn("[Simple] checkSettleStatus error:", e);
      }
    }

    // Consolidate EOA Radius SBC → SimpleAccount
    // Skip if we already know this address can't consolidate (no EIP-3009)
    if (consolidationSkippedForAddress !== addresses.radius) {
      let settleKeys: DerivedKeys | null = null;
      try {
        settleKeys = await getKeys(aesKey);
        await setSettling("processing");
        const result = await consolidateEoaToSimpleAccount(settleKeys.evmPrivateKeyHex, addresses.radius, RELAY_URL_RADIUS);

        if (result.ok && result.amount !== "0.00") {
          console.warn("[Simple] Consolidated $" + result.amount, "tx:", result.txHash);
          pollBalance();
        } else if (!result.ok) {
          // Permanent failure — stop retrying for this address until account switch
          if (result.error?.includes("No relay URL") || result.error?.includes("reverted")) {
            consolidationSkippedForAddress = addresses.radius;
            console.warn("[Simple] Consolidation failed permanently, won't retry:", result.error?.slice(0, 80));
          }
        }
      } catch (e) {
        console.warn("[Simple] Consolidation error:", e);
      } finally {
        if (settleKeys) zeroKeys(settleKeys);
      }
    }

    // Step 2: Check for unsettled stablecoins on Base → settle to Radius
    const { pendingSettle: currentSettle } = await chrome.storage.local.get("pendingSettle");
    if (!currentSettle?.orderId && baseSettleSkippedForAddress !== addresses.eoa) {
      let baseKeys: DerivedKeys | null = null;
      try {
        baseKeys = await getKeys(aesKey);
        const { getUnsettledBalance, settleToRadius } = await import("@simple/core");
        const unsettled = await getUnsettledBalance(addresses.eoa);

        if (unsettled.tokens.length > 0 && parseFloat(unsettled.totalUsd) > 0.001) {
          // Sort by USD value (not raw balance — SBC is 18 decimals vs USDC 6)
          const sorted = unsettled.tokens.sort(
            (a, b) => parseFloat(b.usdAmount) - parseFloat(a.usdAmount),
          );
          const biggest = sorted[0];
          const usdAmount = parseFloat(biggest.usdAmount);

          if (usdAmount >= 0.01) {
            await setSettling("processing");
            console.warn(`[Simple] Settling $${biggest.usdAmount} ${biggest.symbol} from Base → Radius`);

            const RELAY_URL_BASE = `${RELAY_URL}/rpc/base`;
            const result = await settleToRadius(
              baseKeys.evmPrivateKeyHex,
              addresses.radius,
              biggest.symbol,
              usdAmount,
              RELAY_URL_BASE,
            );

            if (result.ok && result.orderId) {
              await chrome.storage.local.set({ pendingSettle: { orderId: result.orderId, ts: Date.now() } });
              console.warn("[Simple] Base settle submitted, orderId:", result.orderId);
            } else if (!result.ok) {
              console.warn("[Simple] Base settle failed:", result.error?.slice(0, 120));
              // Don't retry on permanent failures
              baseSettleSkippedForAddress = addresses.eoa;
            }
          }
        }
      } catch (e) {
        console.warn("[Simple] Base settle error:", e);
        baseSettleSkippedForAddress = addresses.eoa;
      } finally {
        if (baseKeys) zeroKeys(baseKeys);
      }
    }

    await setSettling(null);
    pollBalance();
  } catch (e) {
    console.warn("[Simple] Auto-settle error:", e);
    await setSettling(null);
  } finally {
    settleInProgress = false;
  }
}
