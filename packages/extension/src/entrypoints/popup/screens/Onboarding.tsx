import { useState, useRef, useCallback, useEffect } from "react";
import { PASSWORD_MIN_LENGTH } from "@simple/core";

type Step = "welcome" | "password" | "backup" | "verify" | "import-phrase" | "import-password";

export function Onboarding({ onCreated }: { onCreated: () => void }) {
  const [step, setStep] = useState<Step>("welcome");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [strengthLabel, setStrengthLabel] = useState("");

  // Mnemonic lives in a ref, never in React state (H5 fix)
  // Words are derived from the ref at render time — never stored in state.
  const mnemonicRef = useRef<string>("");

  // Verification state
  const [verifyIndices, setVerifyIndices] = useState<number[]>([]);
  const [verifyInputs, setVerifyInputs] = useState<string[]>(["", "", ""]);

  // Import state
  const [importPhrase, setImportPhrase] = useState("");

  // Password strength meter (async)
  useEffect(() => {
    if (password.length < 4) {
      setStrengthLabel("");
      return;
    }
    let cancelled = false;
    import("@simple/core").then(({ checkPassword }) =>
      checkPassword(password).then((result) => {
        if (!cancelled) setStrengthLabel(result.label);
      }),
    );
    return () => { cancelled = true; };
  }, [password]);

  const handleCreate = useCallback(async () => {
    if (password.length < PASSWORD_MIN_LENGTH) {
      setError(`At least ${PASSWORD_MIN_LENGTH} characters`);
      return;
    }
    if (password !== confirm) {
      setError("Passwords don't match");
      return;
    }
    setCreating(true);
    setError("");
    chrome.runtime.sendMessage(
      { type: "CREATE_WALLET", password },
      async (res: { ok: boolean; error?: string }) => {
        setCreating(false);
        if (res.ok) {
          // Read mnemonic from session storage (never sent over runtime messaging)
          const { tempMnemonic } = await chrome.storage.session.get("tempMnemonic");
          if (tempMnemonic) {
            mnemonicRef.current = tempMnemonic;
            setStep("backup");
          } else {
            setError("Failed to retrieve recovery phrase");
          }
        } else {
          setError(res.error ?? "Something went wrong");
        }
      },
    );
  }, [password, confirm]);

  const handleImport = useCallback(async () => {
    if (password.length < PASSWORD_MIN_LENGTH) {
      setError(`At least ${PASSWORD_MIN_LENGTH} characters`);
      return;
    }
    if (password !== confirm) {
      setError("Passwords don't match");
      return;
    }
    setCreating(true);
    setError("");
    chrome.runtime.sendMessage(
      { type: "IMPORT_WALLET", mnemonic: importPhrase.trim(), password },
      (res: { ok: boolean; error?: string }) => {
        setCreating(false);
        if (res.ok) {
          onCreated();
        } else {
          setError(res.error ?? "Something went wrong");
        }
      },
    );
  }, [password, confirm, importPhrase, onCreated]);

  const startVerification = useCallback(() => {
    // Pick 3 random word indices for verification
    const indices: number[] = [];
    while (indices.length < 3) {
      const i = Math.floor(Math.random() * 12);
      if (!indices.includes(i)) indices.push(i);
    }
    indices.sort((a, b) => a - b);
    setVerifyIndices(indices);
    setVerifyInputs(["", "", ""]);
    setError("");
    setStep("verify");
  }, []);

  const handleVerify = useCallback(() => {
    const words = mnemonicRef.current.split(" ");
    for (let i = 0; i < 3; i++) {
      if (verifyInputs[i].trim().toLowerCase() !== words[verifyIndices[i]].toLowerCase()) {
        setError(`Word #${verifyIndices[i] + 1} is incorrect`);
        return;
      }
    }
    // Clear mnemonic from local ref and session storage
    mnemonicRef.current = "";
    chrome.runtime.sendMessage({ type: "CLEAR_TEMP_MNEMONIC" });
    onCreated();
  }, [verifyInputs, verifyIndices, onCreated]);

  // ── Verify step ──
  if (step === "verify") {
    return (
      <div className="flex flex-col h-screen">
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="w-14 h-14 bg-accent/10 rounded-2xl flex items-center justify-center mb-5">
            <span className="text-2xl font-bold text-accent">$</span>
          </div>
          <h1 className="text-xl font-semibold mb-2">Verify your phrase</h1>
          <p className="text-sm text-text-secondary leading-relaxed mb-6">
            Enter the words at the positions shown below.
          </p>
          <div className="w-full space-y-3 mb-6">
            {verifyIndices.map((wordIdx, i) => (
              <div key={wordIdx} className="flex items-center gap-3">
                <span className="text-sm text-text-secondary w-8 text-right font-mono">#{wordIdx + 1}</span>
                <input
                  type="text"
                  value={verifyInputs[i]}
                  onChange={(e) => {
                    const next = [...verifyInputs];
                    next[i] = e.target.value;
                    setVerifyInputs(next);
                  }}
                  className="flex-1 px-4 py-3 bg-surface border border-border rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
                  autoFocus={i === 0}
                />
              </div>
            ))}
          </div>
          {error && <p className="text-sm text-danger mb-4">{error}</p>}
          <button
            onClick={handleVerify}
            disabled={verifyInputs.some((v) => !v.trim())}
            className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98] disabled:opacity-40"
          >
            Confirm
          </button>
        </div>
      </div>
    );
  }

  // ── Backup step ──
  if (step === "backup") {
    return (
      <div className="flex flex-col h-screen">
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="w-14 h-14 bg-accent/10 rounded-2xl flex items-center justify-center mb-5">
            <span className="text-2xl font-bold text-accent">$</span>
          </div>
          <h1 className="text-xl font-semibold mb-2">Save your recovery phrase</h1>
          <p className="text-sm text-text-secondary leading-relaxed mb-6">
            Write these words down and keep them safe. They're the only way to recover your wallet.
          </p>
          <div className="w-full bg-surface border border-border rounded-xl p-4 mb-6">
            <div className="grid grid-cols-3 gap-2 text-sm font-mono">
              {mnemonicRef.current.split(" ").map((word, i) => (
                <div key={i} className="flex gap-1.5">
                  <span className="text-text-secondary/50 w-5 text-right">{i + 1}</span>
                  <span className="font-medium">{word}</span>
                </div>
              ))}
            </div>
          </div>
          <button
            onClick={startVerification}
            className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98]"
          >
            I've saved it
          </button>
        </div>
      </div>
    );
  }

  // ── Import phrase step ──
  if (step === "import-phrase") {
    return (
      <div className="flex flex-col h-screen">
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="w-14 h-14 bg-accent/10 rounded-2xl flex items-center justify-center mb-5">
            <span className="text-2xl font-bold text-accent">$</span>
          </div>
          <h1 className="text-xl font-semibold mb-2">Import wallet</h1>
          <p className="text-sm text-text-secondary leading-relaxed mb-6">
            Enter your 12-word recovery phrase.
          </p>
          <textarea
            value={importPhrase}
            onChange={(e) => setImportPhrase(e.target.value)}
            placeholder="word1 word2 word3 ..."
            rows={4}
            className="w-full px-4 py-3.5 bg-surface border border-border rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all resize-none mb-4"
            autoFocus
          />
          {error && <p className="text-sm text-danger mb-4">{error}</p>}
          <button
            onClick={() => {
              const words = importPhrase.trim().split(/\s+/);
              if (words.length !== 12) {
                setError("Enter exactly 12 words");
                return;
              }
              setError("");
              setStep("import-password");
            }}
            disabled={!importPhrase.trim()}
            className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98] disabled:opacity-40"
          >
            Continue
          </button>
          <button
            onClick={() => { setStep("welcome"); setError(""); }}
            className="mt-3 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            Back
          </button>
        </div>
      </div>
    );
  }

  // ── Import password step (or create password step) ──
  if (step === "password" || step === "import-password") {
    const isImport = step === "import-password";
    return (
      <div className="flex flex-col h-screen">
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="w-14 h-14 bg-accent/10 rounded-2xl flex items-center justify-center mb-5">
            <span className="text-2xl font-bold text-accent">$</span>
          </div>
          <h1 className="text-xl font-semibold mb-2">Set a password</h1>
          <p className="text-sm text-text-secondary leading-relaxed mb-6">
            This password unlocks your wallet on this device.
          </p>
          <div className="w-full space-y-3 mb-2">
            <input
              type="password"
              placeholder="Password (12+ characters)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-4 py-3.5 bg-surface border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
              autoFocus
            />
            <input
              type="password"
              placeholder="Confirm password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (isImport ? handleImport() : handleCreate())}
              className="w-full px-4 py-3.5 bg-surface border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
            />
          </div>
          {strengthLabel && (
            <p className={`text-xs mb-4 px-1 text-left w-full ${
              strengthLabel === "weak" ? "text-danger" :
              strengthLabel === "fair" ? "text-warning" :
              strengthLabel === "good" ? "text-accent" :
              "text-accent"
            }`}>
              Strength: {strengthLabel}
            </p>
          )}
          {error && (
            <p className="text-sm text-danger mb-4">{error}</p>
          )}
          <button
            onClick={isImport ? handleImport : handleCreate}
            disabled={creating || !password || !confirm}
            className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98] disabled:opacity-40"
          >
            {creating ? (
              <span className="flex items-center justify-center gap-2">
                <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                {isImport ? "Importing…" : "Creating…"}
              </span>
            ) : (
              isImport ? "Import Wallet" : "Create Wallet"
            )}
          </button>
          <button
            onClick={() => { setStep("welcome"); setError(""); }}
            className="mt-3 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            Back
          </button>
        </div>
      </div>
    );
  }

  // ── Welcome screen ──
  return (
    <div className="flex flex-col h-screen">
      <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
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
          onClick={() => setStep("password")}
          className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98]"
        >
          Create Wallet
        </button>
        <button
          onClick={() => setStep("import-phrase")}
          className="w-full mt-3 py-3.5 border border-border rounded-xl font-medium text-base text-text-secondary hover:bg-surface transition-colors active:scale-[0.98]"
        >
          Import Wallet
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
