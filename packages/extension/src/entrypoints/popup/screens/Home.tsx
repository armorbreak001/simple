import { useState, useEffect } from "react";
import { ArrowUp, ArrowDown } from "lucide-react";
import type { Screen } from "../App";

export function Home({ onNavigate }: { onNavigate: (s: Screen) => void }) {
  const [balance, setBalance] = useState<string | null>(null);

  useEffect(() => {
    // Read balance from storage (the background worker keeps this updated)
    chrome.storage.local.get("balance", (r) => {
      setBalance(r.balance ?? "0.00");
    });
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.balance) setBalance(changes.balance.newValue);
    };
    chrome.storage.local.onChanged.addListener(listener);
    return () => chrome.storage.local.onChanged.removeListener(listener);
  }, []);

  return (
    <div className="flex flex-col h-screen">
      {/* Header */}
      <div className="px-6 pt-6 pb-2">
        <p className="text-sm text-text-secondary font-medium">Your balance</p>
      </div>

      {/* Balance */}
      <div className="flex-1 flex flex-col items-center justify-center px-6 -mt-12">
        <span className="balance-amount text-5xl font-semibold tracking-tight">
          {balance === null ? (
            <span className="inline-block w-32 h-12 bg-surface rounded-xl animate-pulse" />
          ) : (
            <>${balance}</>
          )}
        </span>
      </div>

      {/* Actions */}
      <div className="px-6 pb-8">
        <div className="flex gap-3">
          <button
            onClick={() => onNavigate("send")}
            className="flex-1 flex items-center justify-center gap-2 py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98]"
          >
            <ArrowUp size={18} strokeWidth={2.5} />
            Send
          </button>
          <button
            onClick={() => onNavigate("receive")}
            className="flex-1 flex items-center justify-center gap-2 py-3.5 bg-surface border border-border rounded-xl font-medium text-base hover:bg-gray-100 transition-colors active:scale-[0.98]"
          >
            <ArrowDown size={18} strokeWidth={2.5} />
            Receive
          </button>
        </div>
      </div>

      {/* Activity */}
      <div className="border-t border-border px-6 pt-4 pb-6">
        <p className="text-sm font-medium text-text-secondary mb-3">Activity</p>
        <div className="text-center py-6">
          <p className="text-sm text-text-secondary">No transactions yet</p>
          <p className="text-xs text-text-secondary/60 mt-1">
            Receive some dollars to get started
          </p>
        </div>
      </div>
    </div>
  );
}
