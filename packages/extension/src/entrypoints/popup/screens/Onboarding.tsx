import { useState } from "react";

export function Onboarding({ onCreated }: { onCreated: () => void }) {
  const [creating, setCreating] = useState(false);

  const handleCreate = async () => {
    setCreating(true);
    // Ask the background service worker to create the wallet
    chrome.runtime.sendMessage({ type: "CREATE_WALLET" }, () => {
      setCreating(false);
      onCreated();
    });
  };

  return (
    <div className="flex flex-col h-screen">
      <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
        {/* Logo placeholder */}
        <div className="w-20 h-20 bg-accent/10 rounded-3xl flex items-center justify-center mb-6">
          <span className="text-4xl font-bold text-accent">$</span>
        </div>

        <h1 className="text-2xl font-semibold mb-2">Simple</h1>
        <p className="text-text-secondary text-base leading-relaxed mb-8">
          A dollar wallet that just works.
          <br />
          No fees. No gas. No jargon.
        </p>

        <button
          onClick={handleCreate}
          disabled={creating}
          className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98] disabled:opacity-50"
        >
          {creating ? (
            <span className="flex items-center justify-center gap-2">
              <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              Creating…
            </span>
          ) : (
            "Create Dollar Wallet"
          )}
        </button>
      </div>

      <div className="px-8 pb-6">
        <p className="text-xs text-text-secondary/60 text-center leading-relaxed">
          Your wallet is created on this device.
          <br />
          Simple never has access to your money.
        </p>
      </div>
    </div>
  );
}
