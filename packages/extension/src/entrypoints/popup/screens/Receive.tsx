import { useState } from "react";
import { ArrowLeft, Copy, Check } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

const CHAINS = {
  radius: { name: "Direct" },
  base: { name: "Base" },
};
type Chain = keyof typeof CHAINS;

const INSTRUCTIONS: Record<Chain, string> = {
  radius: "Send dollars to this address. They'll appear in your balance instantly.",
  base: "Send USDC or stablecoins on Base. They'll be converted and added to your balance automatically.",
};

export function Receive({
  addresses,
  onBack,
}: {
  addresses: { radius: string; base: string; eoa: string } | null;
  onBack: () => void;
}) {
  const [chain, setChain] = useState<Chain>("radius");
  const [copied, setCopied] = useState(false);

  // Base uses EOA so auto-settle can sign from it directly
  const address = chain === "base" ? (addresses?.eoa ?? "") : (addresses?.[chain] ?? "");

  const handleCopy = () => {
    if (!address) return;
    navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex flex-col h-screen">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 pt-4 pb-2">
        <button
          onClick={onBack}
          className="p-2 -ml-2 hover:bg-surface rounded-lg transition-colors"
        >
          <ArrowLeft size={20} />
        </button>
        <h1 className="text-lg font-semibold">Receive</h1>
      </div>

      {/* Chain picker */}
      <div className="px-6 pt-4 pb-2">
        <div className="flex gap-2">
          {(Object.keys(CHAINS) as Chain[]).map((c) => (
            <button
              key={c}
              onClick={() => setChain(c)}
              className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium transition-all ${
                chain === c
                  ? "bg-[rgb(var(--color-text))] text-white"
                  : "bg-surface text-text-secondary hover:bg-gray-100"
              }`}
            >
              {CHAINS[c].name}
            </button>
          ))}
        </div>
      </div>

      {/* QR and address */}
      <div className="flex-1 flex flex-col items-center justify-center px-6 gap-5">
        <div className="p-4 bg-white border border-border rounded-2xl shadow-sm">
          <QRCodeSVG
            value={address || "0x0"}
            size={180}
            level="M"
            bgColor="#ffffff"
            fgColor="#171717"
          />
        </div>

        <button
          onClick={handleCopy}
          className="flex items-center gap-2 px-4 py-2.5 bg-surface border border-border rounded-xl text-sm font-mono hover:bg-gray-100 transition-colors active:scale-[0.98] max-w-full"
        >
          <span className="truncate">
            {address
              ? `${address.slice(0, 8)}…${address.slice(-6)}`
              : "Loading…"}
          </span>
          {copied ? (
            <Check size={14} className="text-accent shrink-0" />
          ) : (
            <Copy size={14} className="text-text-secondary shrink-0" />
          )}
        </button>
      </div>

      {/* Instructions */}
      <div className="px-6 pb-8">
        <div className="bg-surface border border-border rounded-xl p-4">
          <p className="text-sm text-text-secondary leading-relaxed">
            {INSTRUCTIONS[chain]}
          </p>
        </div>
      </div>
    </div>
  );
}
