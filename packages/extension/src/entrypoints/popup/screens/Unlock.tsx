import { useState, useEffect } from "react";
import { PASSWORD_MIN_LENGTH } from "@simple/core";

export function Unlock({ onUnlocked, onReset }: { onUnlocked: () => void; onReset: () => void }) {
  const [password, setPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  // Password upgrade flow
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [upgrading, setUpgrading] = useState(false);
  const [strengthLabel, setStrengthLabel] = useState("");

  // Strength meter for new password
  useEffect(() => {
    if (newPassword.length < 4) {
      setStrengthLabel("");
      return;
    }
    let cancelled = false;
    import("@simple/core").then(({ checkPassword }) =>
      checkPassword(newPassword).then((result) => {
        if (!cancelled) setStrengthLabel(result.label);
      }),
    );
    return () => { cancelled = true; };
  }, [newPassword]);

  const handleUnlock = async () => {
    if (!password) return;
    setUnlocking(true);
    setError("");
    chrome.runtime.sendMessage(
      { type: "UNLOCK", password },
      (res: { ok: boolean; error?: string; passwordUpgradeRequired?: boolean }) => {
        setUnlocking(false);
        if (res.ok) {
          if (res.passwordUpgradeRequired) {
            setUpgradeRequired(true);
          } else {
            onUnlocked();
          }
        } else {
          setError(res.error ?? "Wrong password");
        }
      },
    );
  };

  const handleUpgrade = async () => {
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setError(`At least ${PASSWORD_MIN_LENGTH} characters`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords don't match");
      return;
    }
    setUpgrading(true);
    setError("");
    chrome.runtime.sendMessage(
      { type: "UPGRADE_PASSWORD", oldPassword: password, newPassword },
      (res: { ok: boolean; error?: string }) => {
        setUpgrading(false);
        if (res.ok) {
          onUnlocked();
        } else {
          setError(res.error ?? "Upgrade failed");
        }
      },
    );
  };

  const skipUpgrade = () => {
    onUnlocked();
  };

  // ── Password upgrade screen ──
  if (upgradeRequired) {
    return (
      <div className="flex flex-col h-screen">
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="w-14 h-14 bg-accent/10 rounded-2xl flex items-center justify-center mb-5">
            <span className="text-2xl font-bold text-accent">$</span>
          </div>
          <h1 className="text-xl font-semibold mb-2">Upgrade your password</h1>
          <p className="text-sm text-text-secondary leading-relaxed mb-6">
            Your current password is too short. Choose a stronger password ({PASSWORD_MIN_LENGTH}+ characters) to protect your wallet.
          </p>
          <div className="w-full space-y-3 mb-2">
            <input
              type="password"
              placeholder={`New password (${PASSWORD_MIN_LENGTH}+ characters)`}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-4 py-3.5 bg-surface border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
              autoFocus
            />
            <input
              type="password"
              placeholder="Confirm new password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleUpgrade()}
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
          {error && <p className="text-sm text-danger mb-4">{error}</p>}
          <button
            onClick={handleUpgrade}
            disabled={upgrading || !newPassword || !confirmPassword}
            className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98] disabled:opacity-40"
          >
            {upgrading ? (
              <span className="flex items-center justify-center gap-2">
                <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                Upgrading…
              </span>
            ) : (
              "Update Password"
            )}
          </button>
          <button
            onClick={skipUpgrade}
            className="mt-3 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            Skip for now
          </button>
        </div>
      </div>
    );
  }

  // ── Reset confirmation screen ──
  if (confirmReset) {
    return (
      <div className="flex flex-col h-screen">
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
          <div className="w-16 h-16 bg-danger/10 rounded-2xl flex items-center justify-center mb-5">
            <span className="text-3xl font-bold text-danger">!</span>
          </div>
          <h1 className="text-xl font-semibold mb-2">Reset wallet</h1>
          <p className="text-sm text-text-secondary leading-relaxed mb-6">
            This will erase your wallet from this device. You will need your 12-word recovery phrase to restore it. Your funds are safe on-chain.
          </p>
          <button
            onClick={() => {
              chrome.runtime.sendMessage({ type: "SIGN_OUT" }, () => {
                onReset();
              });
            }}
            className="w-full py-3.5 bg-danger text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98]"
          >
            Erase and Reset
          </button>
          <button
            onClick={() => setConfirmReset(false)}
            className="mt-3 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // ── Normal unlock screen ──
  return (
    <div className="flex flex-col h-screen">
      <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
        <div className="w-16 h-16 bg-accent/10 rounded-2xl flex items-center justify-center mb-5">
          <span className="text-3xl font-bold text-accent">$</span>
        </div>
        <h1 className="text-xl font-semibold mb-2">Welcome back</h1>
        <p className="text-sm text-text-secondary leading-relaxed mb-6">
          Enter your password to unlock.
        </p>
        <input
          type="password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleUnlock()}
          className="w-full px-4 py-3.5 bg-surface border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all mb-4"
          autoFocus
        />
        {error && (
          <p className="text-sm text-danger mb-4">{error}</p>
        )}
        <button
          onClick={handleUnlock}
          disabled={unlocking || !password}
          className="w-full py-3.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-base hover:opacity-90 transition-opacity active:scale-[0.98] disabled:opacity-40"
        >
          {unlocking ? (
            <span className="flex items-center justify-center gap-2">
              <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              Unlocking…
            </span>
          ) : (
            "Unlock"
          )}
        </button>
        <button
          onClick={() => setConfirmReset(true)}
          className="mt-4 text-sm text-text-secondary hover:text-text-primary transition-colors"
        >
          Forgot password?
        </button>
      </div>
    </div>
  );
}
