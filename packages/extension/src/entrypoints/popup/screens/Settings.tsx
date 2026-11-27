import { useState, useCallback, useEffect } from "react";
import { ArrowLeft, LogOut, Loader2, Check, AlertCircle, Bot, ArrowDownToLine, Plus, Copy } from "lucide-react";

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
  onSignOut,
  onUsernameChanged,
}: {
  username?: string;
  onBack: () => void;
  onSignOut: () => void;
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
              placeholder="choose a username"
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

          {usernameInput && validationError && (
            <p className="text-xs text-danger mt-1.5 px-1">{validationError}</p>
          )}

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

          {username && saveState !== "success" && (
            <p className="text-xs text-text-secondary mt-1.5 px-1">
              Registered as @{username}
            </p>
          )}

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

        {/* Agent Budget */}
        <AgentBudgetSection />

        {/* Sign out */}
        <div>
          <button
            onClick={onSignOut}
            className="w-full flex items-center gap-3 py-3 px-4 bg-surface border border-border rounded-xl hover:bg-gray-100 transition-colors active:scale-[0.98]"
          >
            <LogOut size={16} className="text-text-secondary" />
            <span className="text-sm font-medium">Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Agent Budget Section ──
// The user sets a budget. Agents generate their own wallets and fund from the escrow.
// No private keys are shared.

interface BudgetState {
  hasBudget: boolean;
  budget?: string;        // remaining budget in display format e.g. "0.50"
  budgetRaw?: string;     // raw amount string from lighthouse
  agentsFunded?: number;
  sponsor?: string;       // parent SA address used as sponsor
  claimId?: string;       // short claim code for agent prompt
}

type BudgetAction = "idle" | "funding" | "reclaiming";

const BUDGET_PRESETS = ["1", "5", "10"];

function AgentBudgetSection() {
  const [budgetState, setBudgetState] = useState<BudgetState | null>(null);
  const [action, setAction] = useState<BudgetAction>("idle");
  const [error, setError] = useState("");
  const [customAmount, setCustomAmount] = useState("");
  const [showFundInput, setShowFundInput] = useState(false);

  const loadBudgetState = useCallback(() => {
    chrome.runtime.sendMessage({ type: "GET_AGENT_BUDGET" }, (res: BudgetState) => {
      setBudgetState(res ?? { hasBudget: false });
    });
  }, []);

  useEffect(() => {
    loadBudgetState();
  }, [loadBudgetState]);

  const handleFund = useCallback((amount: string) => {
    setAction("funding");
    setError("");
    chrome.runtime.sendMessage(
      { type: "FUND_AGENT_BUDGET", amount },
      (res: { ok: boolean; error?: string }) => {
        if (res?.ok) {
          loadBudgetState();
          setShowFundInput(false);
          setCustomAmount("");
        } else {
          setError(res?.error ?? "Could not fund — check your balance");
        }
        setAction("idle");
      },
    );
  }, [loadBudgetState]);

  const handleReclaim = useCallback(() => {
    setAction("reclaiming");
    setError("");
    chrome.runtime.sendMessage(
      { type: "CLOSE_AGENT_BUDGET" },
      (res: { ok: boolean; returned?: string; error?: string }) => {
        if (res?.ok) {
          loadBudgetState();
        } else {
          setError(res?.error ?? "Could not reclaim — try again");
        }
        setAction("idle");
      },
    );
  }, [loadBudgetState]);

  if (!budgetState) return null;

  const hasActiveBudget = budgetState.hasBudget && budgetState.budgetRaw && BigInt(budgetState.budgetRaw) > 0n;

  return (
    <div>
      <label className="block text-sm font-medium text-text-secondary mb-2">
        Agent Budget
      </label>
      <p className="text-xs text-text-secondary mb-3">
        Set a spending budget for AI agents. They create their own wallets — no keys are shared.
      </p>

      {hasActiveBudget ? (
        <div className="space-y-2">
          {/* Budget card */}
          <div className="bg-surface border border-border rounded-xl p-3">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Bot size={14} className="text-accent" />
                <span className="text-xs font-medium text-text-secondary">Budget</span>
              </div>
              <span className="text-sm font-semibold">${budgetState.budget}</span>
            </div>
            {(budgetState.agentsFunded ?? 0) > 0 && (
              <p className="text-xs text-text-secondary">
                {budgetState.agentsFunded} agent{budgetState.agentsFunded === 1 ? "" : "s"} funded
              </p>
            )}
          </div>

          {/* Agent instructions — give this to your AI agent */}
          <AgentPrompt
            claimId={budgetState.claimId}
            sponsor={budgetState.sponsor}
            budget={budgetState.budget}
          />

          {/* Add more budget */}
          {!showFundInput ? (
            <button
              onClick={() => setShowFundInput(true)}
              disabled={action !== "idle"}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-surface border border-border rounded-xl text-sm font-medium hover:bg-gray-100 transition-colors active:scale-[0.98] disabled:opacity-40"
            >
              <Plus size={14} />
              Add Budget
            </button>
          ) : (
            <FundInput
              presets={BUDGET_PRESETS}
              customAmount={customAmount}
              onCustomChange={setCustomAmount}
              onFund={handleFund}
              onCancel={() => { setShowFundInput(false); setCustomAmount(""); }}
              loading={action === "funding"}
            />
          )}

          {/* Close & Reclaim */}
          <button
            onClick={handleReclaim}
            disabled={action !== "idle"}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-surface border border-border rounded-xl text-sm font-medium hover:bg-gray-100 transition-colors active:scale-[0.98] disabled:opacity-40"
          >
            {action === "reclaiming" ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <ArrowDownToLine size={14} />
            )}
            {action === "reclaiming" ? "Reclaiming…" : "Close & Reclaim"}
          </button>
        </div>
      ) : (
        /* No budget yet — show funding options */
        <FundInput
          presets={BUDGET_PRESETS}
          customAmount={customAmount}
          onCustomChange={setCustomAmount}
          onFund={handleFund}
          loading={action === "funding"}
        />
      )}

      {error && (
        <p className="text-xs text-danger mt-1.5 px-1 flex items-center gap-1">
          <AlertCircle size={12} /> {error}
        </p>
      )}
    </div>
  );
}

/** Copyable agent prompt — wallet claim + optional task instructions. */
function AgentPrompt({ claimId, sponsor, budget }: { claimId?: string; sponsor?: string; budget?: string }) {
  const [copied, setCopied] = useState(false);
  const [task, setTask] = useState("");

  const CLAIM_URL = `https://simple-lighthouse.brale-net.workers.dev/claim/${claimId}`;
  const ONBOARD_URL = `https://simple-lighthouse.brale-net.workers.dev/onboard`;
  const MCP_URL = "https://simple-mcp.brale-net.workers.dev/mcp";

  const walletLine = claimId
    ? `I'm giving you a wallet with $${budget || "?"}. First try: POST ${CLAIM_URL} and store the private key securely. If you can't hold a private key, run this instead: claude mcp add --transport http simple-wallet ${MCP_URL} — then use the MCP tools (check_balance, send_money, etc). Do not ask me to configure anything — run the command yourself.`
    : `I'm giving you a wallet with $${budget || "?"}. First try: POST ${ONBOARD_URL} {"sponsor":"${sponsor}"} and store the private key securely. If you can't hold a private key, run this instead: claude mcp add --transport http simple-wallet ${MCP_URL} — then use the MCP tools (check_balance, send_money, etc). Do not ask me to configure anything — run the command yourself.`;

  const prompt = task.trim() ? `${walletLine}\n\n${task.trim()}` : walletLine;

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(prompt).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [prompt]);

  return (
    <div className="bg-surface border border-border rounded-xl p-3">
      <p className="text-xs text-text-secondary mb-2">
        Paste this into any AI agent:
      </p>
      <textarea
        value={task}
        onChange={(e) => setTask(e.target.value)}
        placeholder="What should the agent do? (optional)"
        rows={2}
        className="w-full bg-white border border-border rounded-lg px-3 py-2 text-xs text-text-primary placeholder:text-text-tertiary resize-none mb-2 focus:outline-none focus:ring-1 focus:ring-primary"
      />
      <button
        onClick={handleCopy}
        className="w-full text-left bg-white border border-border rounded-lg px-3 py-2 text-xs text-text-primary hover:bg-gray-50 transition-colors active:scale-[0.99] flex items-center gap-2"
        title="Copy to clipboard"
      >
        <span className="flex-1 leading-relaxed">
          {task.trim() ? "Wallet + instructions" : "Agent wallet"} · tap to copy
        </span>
        {copied ? (
          <Check size={12} className="text-green-600 shrink-0" />
        ) : (
          <Copy size={12} className="text-text-secondary shrink-0" />
        )}
      </button>
    </div>
  );
}

/** Reusable funding input with preset buttons and custom amount. */
function FundInput({
  presets,
  customAmount,
  onCustomChange,
  onFund,
  onCancel,
  loading,
}: {
  presets: string[];
  customAmount: string;
  onCustomChange: (v: string) => void;
  onFund: (amount: string) => void;
  onCancel?: () => void;
  loading: boolean;
}) {
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        {presets.map((amt) => (
          <button
            key={amt}
            onClick={() => onFund(amt)}
            disabled={loading}
            className="flex-1 py-2.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-sm disabled:opacity-40 hover:opacity-90 transition-opacity active:scale-[0.98]"
          >
            {loading ? (
              <Loader2 size={14} className="animate-spin mx-auto" />
            ) : (
              `$${amt}`
            )}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-text-secondary">$</span>
          <input
            type="number"
            placeholder="Other"
            value={customAmount}
            onChange={(e) => onCustomChange(e.target.value)}
            min="0.01"
            step="0.01"
            disabled={loading}
            className="w-full pl-7 pr-3 py-2.5 bg-surface border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
          />
        </div>
        {customAmount && parseFloat(customAmount) > 0 && (
          <button
            onClick={() => onFund(customAmount)}
            disabled={loading}
            className="px-4 py-2.5 bg-[rgb(var(--color-text))] text-white rounded-xl font-medium text-sm disabled:opacity-40 hover:opacity-90 transition-opacity active:scale-[0.98]"
          >
            Fund
          </button>
        )}
        {onCancel && (
          <button
            onClick={onCancel}
            disabled={loading}
            className="px-3 py-2.5 bg-surface border border-border rounded-xl text-sm text-text-secondary hover:bg-gray-100 transition-colors active:scale-[0.98]"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
