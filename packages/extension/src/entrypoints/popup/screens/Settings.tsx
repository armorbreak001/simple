import { useState, useCallback, useEffect } from "react";
import { ArrowLeft, Lock, Loader2, Check, AlertCircle, Bot, Copy, Trash2 } from "lucide-react";

const USERNAME_REGEX = /^[a-z0-9_]+$/;
const USERNAME_MIN = 3;
const USERNAME_MAX = 20;

function validateUsername(value: string): string | null {
  if (value.length < USERNAME_MIN) return `At least ${USERNAME_MIN} characters`;
  if (value.length > USERNAME_MAX) return `At most ${USERNAME_MAX} characters`;
  if (!USERNAME_REGEX.test(value)) return "Lowercase letters, numbers, and underscores only";
  return null;
}

type SaveState = "idle" | "saving" | "success" | "error";

export function Settings({
  username,
  onBack,
  onLock,
  onUsernameChanged,
}: {
  username?: string;
  onBack: () => void;
  onLock: () => void;
  onUsernameChanged: () => void;
}) {
  const [usernameInput, setUsernameInput] = useState(username ?? "");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [errorMsg, setErrorMsg] = useState("");

  const validationError = usernameInput ? validateUsername(usernameInput) : null;
  const hasChanged = usernameInput !== (username ?? "");
  const canSave = hasChanged && usernameInput.length >= USERNAME_MIN && !validationError;

  const handleSave = useCallback(async () => {
    if (!canSave) return;
    setSaveState("saving");
    setErrorMsg("");

    chrome.runtime.sendMessage(
      { type: "REGISTER_USERNAME", username: usernameInput },
      (res: { ok: boolean; error?: string }) => {
        if (res?.ok) {
          setSaveState("success");
          onUsernameChanged();
          setTimeout(() => setSaveState("idle"), 2000);
        } else {
          setSaveState("error");
          setErrorMsg(res?.error ?? "Could not register — try again later");
        }
      },
    );
  }, [canSave, usernameInput, onUsernameChanged]);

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
        <h1 className="text-lg font-semibold">Settings</h1>
      </div>

      <div className="flex-1 px-6 pt-6 space-y-8 overflow-y-auto">
        {/* Username */}
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-2">
            Username
          </label>
          <div className="relative">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-medium text-text-secondary">
              @
            </span>
            <input
              type="text"
              placeholder="alice"
              value={usernameInput}
              onChange={(e) => {
                setUsernameInput(e.target.value.toLowerCase().slice(0, USERNAME_MAX));
                setSaveState("idle");
                setErrorMsg("");
              }}
              disabled={saveState === "saving"}
              className="w-full pl-9 pr-4 py-3 bg-surface border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
            />
          </div>

          {/* Inline validation */}
          {usernameInput && validationError && (
            <p className="text-xs text-danger mt-1.5 px-1">{validationError}</p>
          )}

          {/* Status messages */}
          {saveState === "success" && (
            <p className="text-xs text-green-600 mt-1.5 px-1 flex items-center gap-1">
              <Check size={12} /> Registered as @{usernameInput}
            </p>
          )}
          {saveState === "error" && (
            <p className="text-xs text-danger mt-1.5 px-1 flex items-center gap-1">
              <AlertCircle size={12} /> {errorMsg}
            </p>
          )}

          {/* Current username display */}
          {username && saveState !== "success" && (
            <p className="text-xs text-text-secondary mt-1.5 px-1">
              Registered as @{username}
            </p>
          )}

          {/* Save button */}
          {canSave && (
            <button
              onClick={handleSave}
              disabled={saveState === "saving"}
              className="mt-3 w-full py-2.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-sm disabled:opacity-40 hover:opacity-90 transition-opacity active:scale-[0.98]"
            >
              {saveState === "saving" ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 size={14} className="animate-spin" />
                  Registering…
                </span>
              ) : (
                "Save Username"
              )}
            </button>
          )}
        </div>

        {/* Agent Wallet */}
        <AgentWalletSection />

        {/* Lock wallet */}
        <div>
          <button
            onClick={onLock}
            className="w-full flex items-center gap-3 py-3 px-4 bg-surface border border-border rounded-xl hover:bg-gray-100 transition-colors active:scale-[0.98]"
          >
            <Lock size={16} className="text-text-secondary" />
            <span className="text-sm font-medium">Lock Wallet</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Agent Wallet Sub-section ──

type AgentState = { hasAgent: false } | { hasAgent: true; eoa: string; radius: string; createdAt: string };
type AgentAction = "idle" | "generating" | "copying" | "revoking";

function AgentWalletSection() {
  const [agentState, setAgentState] = useState<AgentState | null>(null);
  const [action, setAction] = useState<AgentAction>("idle");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const loadAgentState = useCallback(() => {
    chrome.runtime.sendMessage({ type: "GET_AGENT_STATE" }, (res: AgentState) => {
      setAgentState(res ?? { hasAgent: false });
    });
  }, []);

  useEffect(() => {
    loadAgentState();
  }, [loadAgentState]);

  const handleGenerate = useCallback(() => {
    setAction("generating");
    setError("");
    chrome.runtime.sendMessage(
      { type: "GENERATE_AGENT_WALLET" },
      (res: { ok: boolean; error?: string }) => {
        if (res?.ok) {
          loadAgentState();
        } else {
          setError(res?.error ?? "Failed to generate agent wallet");
        }
        setAction("idle");
      },
    );
  }, [loadAgentState]);

  const handleCopyPrompt = useCallback(() => {
    setAction("copying");
    setError("");
    chrome.runtime.sendMessage(
      { type: "GET_AGENT_PROMPT" },
      (res: { ok: boolean; prompt?: string; error?: string }) => {
        if (res?.ok && res.prompt) {
          navigator.clipboard.writeText(res.prompt).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        } else {
          setError(res?.error ?? "Could not build prompt");
        }
        setAction("idle");
      },
    );
  }, []);

  const handleRevoke = useCallback(() => {
    setAction("revoking");
    chrome.runtime.sendMessage({ type: "REVOKE_AGENT_WALLET" }, () => {
      setAgentState({ hasAgent: false });
      setAction("idle");
    });
  }, []);

  if (!agentState) return null;

  return (
    <div>
      <label className="block text-sm font-medium text-text-secondary mb-2">
        Agent Wallet
      </label>

      {!agentState.hasAgent ? (
        <button
          onClick={handleGenerate}
          disabled={action === "generating"}
          className="w-full flex items-center gap-3 py-3 px-4 bg-surface border border-border rounded-xl hover:bg-gray-100 transition-colors active:scale-[0.98] disabled:opacity-40"
        >
          {action === "generating" ? (
            <Loader2 size={16} className="animate-spin text-text-secondary" />
          ) : (
            <Bot size={16} className="text-text-secondary" />
          )}
          <span className="text-sm font-medium">
            {action === "generating" ? "Generating…" : "Generate Agent Wallet"}
          </span>
        </button>
      ) : (
        <div className="space-y-2">
          {/* Agent address */}
          <div className="bg-surface border border-border rounded-xl p-3">
            <div className="flex items-center gap-2 mb-1">
              <Bot size={14} className="text-accent" />
              <span className="text-xs font-medium text-text-secondary">Agent EOA</span>
            </div>
            <p className="text-xs font-mono text-text break-all">{agentState.eoa}</p>
          </div>

          {/* Copy prompt */}
          <button
            onClick={handleCopyPrompt}
            disabled={action !== "idle"}
            className="w-full flex items-center gap-3 py-2.5 px-4 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-sm disabled:opacity-40 hover:opacity-90 transition-opacity active:scale-[0.98]"
          >
            {copied ? (
              <Check size={14} />
            ) : (
              <Copy size={14} />
            )}
            {copied ? "Copied!" : "Copy Agent Prompt"}
          </button>

          {/* Revoke */}
          <button
            onClick={handleRevoke}
            disabled={action !== "idle"}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 text-danger bg-surface border border-border rounded-xl text-sm font-medium hover:bg-red-50 transition-colors active:scale-[0.98] disabled:opacity-40"
          >
            <Trash2 size={14} />
            Revoke Agent Wallet
          </button>
        </div>
      )}

      {error && (
        <p className="text-xs text-danger mt-1.5 px-1 flex items-center gap-1">
          <AlertCircle size={12} /> {error}
        </p>
      )}
    </div>
  );
}
