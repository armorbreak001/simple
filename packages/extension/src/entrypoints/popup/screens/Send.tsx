import { useState } from "react";
import { ArrowLeft, Check } from "lucide-react";

export function Send({ onBack }: { onBack: () => void }) {
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const canSend = amount && parseFloat(amount) > 0 && recipient.length > 8;

  const handleSend = async () => {
    if (!canSend) return;
    setSending(true);
    // Send message to background service worker
    chrome.runtime.sendMessage({
      type: "SEND",
      amount: parseFloat(amount),
      to: recipient,
    });
    // Optimistic: show success after a beat
    setTimeout(() => {
      setSending(false);
      setSent(true);
      setTimeout(onBack, 1500);
    }, 2000);
  };

  if (sent) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4">
        <div className="w-14 h-14 bg-accent/10 rounded-full flex items-center justify-center">
          <Check size={28} className="text-accent" strokeWidth={2.5} />
        </div>
        <p className="text-lg font-medium">Sent ${amount}</p>
        <p className="text-sm text-text-secondary">Fee: $0.00</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 pt-4 pb-2">
        <button onClick={onBack} className="p-2 -ml-2 hover:bg-surface rounded-lg transition-colors">
          <ArrowLeft size={20} />
        </button>
        <h1 className="text-lg font-semibold">Send</h1>
      </div>

      {/* Form */}
      <div className="flex-1 px-6 pt-6 space-y-6">
        {/* Amount input */}
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2">Amount</label>
          <div className="relative">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-medium text-text-secondary">$</span>
            <input
              type="number"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full pl-10 pr-4 py-4 text-2xl font-medium bg-surface border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all balance-amount"
              autoFocus
            />
          </div>
        </div>

        {/* Recipient */}
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2">To</label>
          <input
            type="text"
            placeholder="Wallet address"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            className="w-full px-4 py-3.5 bg-surface border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all font-mono"
          />
        </div>

        {/* Fee line */}
        <div className="flex justify-between items-center px-1">
          <span className="text-sm text-text-secondary">Fee</span>
          <span className="text-sm font-medium text-accent">$0.00</span>
        </div>
      </div>

      {/* Send button */}
      <div className="px-6 pb-8">
        <button
          onClick={handleSend}
          disabled={!canSend || sending}
          className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base disabled:opacity-40 hover:opacity-90 transition-opacity active:scale-[0.98]"
        >
          {sending ? (
            <span className="flex items-center justify-center gap-2">
              <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              Sending…
            </span>
          ) : (
            "Send"
          )}
        </button>
      </div>
    </div>
  );
}
