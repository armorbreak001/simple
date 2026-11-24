import { useState, useEffect } from "react";
import { ArrowLeft, Copy, Check } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

const CHAIN_LABELS = {
  radius: { name: "Dollar Network", color: "#22c55e" },
  base: { name: "Base", color: "#0052FF" },
  solana: { name: "Solana", color: "#9945FF" },
} as const;

type Chain = keyof typeof CHAIN_LABELS;

export function Receive({ onBack }: { onBack: () => void }) {
  const [chain, setChain] = useState<Chain>("radius");
  const [address, setAddress] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    chrome.storage.local.get("addresses", (r) => {
      const addrs = r.addresses ?? {};
      setAddress(addrs[chain] ?? "");
    });
  }, [chain]);

  const handleCopy = () => {
    if (!address) return;
    navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const assets = chain === "base"
    ? "SBC, USDC, cfUSD, or USDGLO"
    : chain === "solana"
      ? "SBC"
      : "SBC";

  return (
    <div className="flex flex-col h-screen">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 pt-4 pb-2">
        <button onClick={onBack} className="p-2 -ml-2 hover:bg-surface rounded-lg transition-colors">
          <ArrowLeft size={20} />
        </button>
        <h1 className="text-lg font-semibold">Receive</h1>
      </div>

      {/* Chain picker */}
      <div className="px-6 pt-4 pb-2">
        <div className="flex gap-2">
          {(Object.keys(CHAIN_LABELS) as Chain[]).map((c) => (
            <button
              key={c}
              onClick={() => setChain(c)}
              className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium transition-all ${
                chain === c
                  ? "bg-[rgb(var(--color-text))] text-white"
                  : "bg-surface text-text-secondary hover:bg-gray-100"
              }`}
            >
              {CHAIN_LABELS[c].name}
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
            {address ? `${address.slice(0, 8)}…${address.slice(-6)}` : "Loading…"}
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
            Send <span className="font-medium text-[rgb(var(--color-text))]">{assets}</span> on{" "}
            <span className="font-medium text-[rgb(var(--color-text))]">{CHAIN_LABELS[chain].name}</span>{" "}
            to this address. It will be added to your dollar balance automatically.
          </p>
        </div>
      </div>
    </div>
  );
}
