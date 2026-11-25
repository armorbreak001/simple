import { useState, useCallback } from "react";
import { ArrowUp, ArrowDown, ArrowDownLeft, ArrowUpRight, ChevronDown, Plus, Lock } from "lucide-react";
import type { Screen } from "../App";

interface ActivityItem {
  id: string;
  type: "receive" | "send";
  amount: string;
  chain: string;
  counterparty: string;
  txHash: string;
  timestamp: string;
  detailUrl: string;
  asset: string;
}

interface AccountInfo {
  index: number;
  addresses: { radius?: string; eoa?: string };
}

function truncate(addr: string): string {
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function timeAgo(isoTimestamp: string): string {
  const now = Date.now();
  const then = new Date(isoTimestamp).getTime();
  const diff = now - then;

  if (isNaN(then)) return "";

  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(isoTimestamp).toLocaleDateString();
}

export function Home({
  balance,
  activity,
  settling,
  accounts,
  activeIndex,
  onNavigate,
  onRefresh,
  onLock,
  _activityDebug,
}: {
  balance: string;
  activity: ActivityItem[];
  settling: string | null;
  accounts: AccountInfo[];
  activeIndex: number;
  onNavigate: (s: Screen) => void;
  onRefresh: () => void;
  onLock: () => void;
  _activityDebug?: { ts: number; count?: number; error?: string; msg?: string; addr?: string } | null;
}) {
  const [showAccountMenu, setShowAccountMenu] = useState(false);

  const switchAccount = useCallback((index: number) => {
    setShowAccountMenu(false);
    chrome.runtime.sendMessage({ type: "SWITCH_ACCOUNT", index });
  }, []);

  const addAccount = useCallback(() => {
    setShowAccountMenu(false);
    chrome.runtime.sendMessage(
      { type: "ADD_ACCOUNT" },
      () => { /* state refresh handled by storage listener */ },
    );
  }, []);
  return (
    <div className="flex flex-col h-screen">
      {/* Header with account switcher and lock */}
      <div className="px-6 pt-5 pb-2 flex items-center justify-between">
        <div className="relative">
          <button
            onClick={() => setShowAccountMenu(!showAccountMenu)}
            className="flex items-center gap-1.5 text-sm font-medium text-text-secondary hover:text-text-primary transition-colors"
          >
            Account {activeIndex + 1}
            <ChevronDown size={14} />
          </button>
          {showAccountMenu && (
            <div className="absolute top-8 left-0 z-50 bg-white border border-border rounded-xl shadow-lg py-1 min-w-[160px]">
              {accounts.map((acct) => (
                <button
                  key={acct.index}
                  onClick={() => switchAccount(acct.index)}
                  className={`w-full text-left px-4 py-2.5 text-sm hover:bg-gray-50 transition-colors ${
                    acct.index === activeIndex ? "font-semibold text-accent" : "text-text-primary"
                  }`}
                >
                  Account {acct.index + 1}
                  {acct.addresses?.radius && (
                    <span className="block text-xs text-text-secondary font-mono">
                      {truncate(acct.addresses.radius)}
                    </span>
                  )}
                </button>
              ))}
              <div className="border-t border-border my-1" />
              <button
                onClick={addAccount}
                className="w-full text-left px-4 py-2.5 text-sm text-text-secondary hover:bg-gray-50 transition-colors flex items-center gap-2"
              >
                <Plus size={14} />
                Add account
              </button>
            </div>
          )}
        </div>
        <button
          onClick={onLock}
          className="p-2 text-text-secondary hover:text-text-primary transition-colors rounded-lg hover:bg-gray-50"
          title="Lock wallet"
        >
          <Lock size={16} />
        </button>
      </div>

      {/* Balance — tap to refresh */}
      <div
        className="flex-1 flex flex-col items-center justify-center px-6 -mt-12 cursor-pointer active:opacity-60 transition-opacity"
        onClick={onRefresh}
      >
        <span className="balance-amount text-5xl font-semibold tracking-tight">
          ${balance}
        </span>
        {settling && (
          <div className="flex items-center gap-2 mt-3">
            <div className="w-3 h-3 border-2 border-text-secondary border-t-transparent rounded-full animate-spin" />
            <span className="text-xs text-text-secondary">{settling}</span>
          </div>
        )}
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
      <div className="border-t border-border px-6 pt-4 pb-6 flex-shrink-0 overflow-y-auto" style={{ maxHeight: "240px" }}>
        <p className="text-sm font-medium text-text-secondary mb-3">Activity</p>

        {/* Temporary debug info — remove before shipping */}
        {_activityDebug && (
          <div className="mb-2 p-2 bg-yellow-50 rounded text-[10px] font-mono text-yellow-800 break-all">
            {_activityDebug.error
              ? `❌ ${_activityDebug.error}`
              : _activityDebug.msg
                ? `⚠️ ${_activityDebug.msg}`
                : `✅ ${_activityDebug.count ?? 0} items | ${_activityDebug.addr?.slice(0, 10)}…`}
            {" | "}
            {new Date(_activityDebug.ts).toLocaleTimeString()}
          </div>
        )}

        {activity.length === 0 ? (
          <div className="text-center py-6">
            <p className="text-sm text-text-secondary">No transactions yet</p>
            <p className="text-xs text-text-secondary/60 mt-1">
              Receive some dollars to get started
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            {activity.map((item) => (
              <a
                key={item.id}
                href={item.detailUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-3 py-2.5 px-2 -mx-2 rounded-lg hover:bg-gray-50 transition-colors cursor-pointer"
              >
                {/* Icon */}
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${
                    item.type === "receive"
                      ? "bg-green-50 text-green-600"
                      : "bg-gray-100 text-gray-600"
                  }`}
                >
                  {item.type === "receive" ? (
                    <ArrowDownLeft size={16} strokeWidth={2.5} />
                  ) : (
                    <ArrowUpRight size={16} strokeWidth={2.5} />
                  )}
                </div>

                {/* Details */}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-text-primary">
                    {item.type === "receive" ? "Received" : "Sent"}
                  </p>
                  <p className="text-xs text-text-secondary truncate">
                    {item.counterparty === "Deposit"
                      ? "Settled from deposit"
                      : `${item.type === "receive" ? "From" : "To"} ${truncate(item.counterparty)}`}
                    {item.timestamp ? ` · ${timeAgo(item.timestamp)}` : ""}
                  </p>
                </div>

                {/* Amount */}
                <div className="text-right flex-shrink-0">
                  <p
                    className={`text-sm font-semibold ${
                      item.type === "receive" ? "text-green-600" : "text-text-primary"
                    }`}
                  >
                    {item.type === "receive" ? "+" : "−"}${item.amount}
                  </p>
                </div>
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
