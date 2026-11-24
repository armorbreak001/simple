import { useState, useEffect } from "react";
import { Home } from "./screens/Home";
import { Send } from "./screens/Send";
import { Receive } from "./screens/Receive";
import { Onboarding } from "./screens/Onboarding";

export type Screen = "onboarding" | "home" | "send" | "receive";

export function App() {
  const [screen, setScreen] = useState<Screen>("home");
  const [hasWallet, setHasWallet] = useState<boolean | null>(null);

  useEffect(() => {
    // Check if a wallet exists in storage
    chrome.storage.local.get("vault", (result) => {
      setHasWallet(!!result.vault);
    });
  }, []);

  if (hasWallet === null) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!hasWallet && screen !== "home") {
    return <Onboarding onCreated={() => { setHasWallet(true); setScreen("home"); }} />;
  }

  if (!hasWallet) {
    return <Onboarding onCreated={() => { setHasWallet(true); setScreen("home"); }} />;
  }

  switch (screen) {
    case "send":
      return <Send onBack={() => setScreen("home")} />;
    case "receive":
      return <Receive onBack={() => setScreen("home")} />;
    default:
      return <Home onNavigate={setScreen} />;
  }
}
