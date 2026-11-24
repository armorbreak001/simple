// MV3 background service worker for Simple.
// Handles wallet creation, balance polling, and transaction signing.
// Keys are held in memory only while the vault is unlocked.

import { defineBackground } from "wxt/sandbox";

export default defineBackground(() => {
  console.log("[Simple] Background service worker started");

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg.type) {
      case "CREATE_WALLET":
        handleCreateWallet().then(() => sendResponse({ ok: true }));
        return true; // async response

      case "SEND":
        handleSend(msg.amount, msg.to).then((r) => sendResponse(r));
        return true;

      case "GET_BALANCE":
        sendResponse({ balance: "0.00" });
        return false;
    }
  });

  // Poll balance every 15 seconds when the wallet exists
  setInterval(async () => {
    const { vault } = await chrome.storage.local.get("vault");
    if (!vault) return;
    // Placeholder: in production, this reads SBC balanceOf from Radius
    // and converts to USD display using the 1:1 peg assumption.
  }, 15_000);
});

async function handleCreateWallet() {
  // Placeholder: in production, this generates a BIP-39 mnemonic,
  // derives keys, encrypts with WebAuthn PRF, and stores the vault.
  // For now, store a flag so the UI knows a wallet exists.
  const mockAddress = "0x" + Array.from(crypto.getRandomValues(new Uint8Array(20)))
    .map(b => b.toString(16).padStart(2, "0")).join("");

  await chrome.storage.local.set({
    vault: { created: Date.now() },
    balance: "0.00",
    addresses: {
      radius: mockAddress,
      base: mockAddress,
      solana: "placeholder",
    },
  });
}

async function handleSend(amount: number, to: string) {
  // Placeholder: in production, this builds and signs a UserOp,
  // sends through the relay Worker, and updates the balance.
  console.log(`[Simple] Send $${amount} to ${to}`);
  return { ok: true, hash: "0x0" };
}
