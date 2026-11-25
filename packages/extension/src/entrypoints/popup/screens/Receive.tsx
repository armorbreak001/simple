import { useState } from "react";
import { ArrowLeft, Copy, Check } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

export function Receive({
  addresses,
  onBack,
}: {
  addresses: { radius: string; base: string; eoa: string } | null;
  onBack: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const address = addresses?.eoa ?? "";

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
            Send USDC or stablecoins to this address on Base. They'll be
            converted and added to your balance automatically.
          </p>
          <p className="text-xs text-text-secondary/60 mt-2">
            Most stablecoins on Base are accepted.
          </p>
        </div>
      </div>
    </div>
  );
}
