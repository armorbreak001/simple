#!/usr/bin/env npx tsx
/**
 * Simple CLI — the terminal interface for the Simple wallet network.
 *
 * Usage:
 *   simple <command> [args]
 *   npx tsx packages/cli/src/cli.ts <command> [args]
 *
 * Commands:
 *   onboard          Generate a funded wallet
 *   balance          Check your balance
 *   send <to> <amt>  Send SBC to an address or @username
 *   discover         Explore the network
 *   bounties         List available bounties
 *   bounties claim   Claim a bounty
 *   sweep            Consolidate EOA → SA
 *   report <msg>     Submit feedback
 *   register         Register a parent-funded wallet
 *   fund <addrs> <a> Batch fund children
 *   test             Run the full lifecycle test
 *   info             Show wallet addresses
 *   help             Show this help
 *
 * Global flags:
 *   --store <path>   Override wallet store (default: ~/.simple/)
 *
 * Environment:
 *   SIMPLE_STORE     Override wallet store path
 */
import { onboard } from "./commands/onboard.js";
import { balance } from "./commands/balance.js";
import { send } from "./commands/send.js";
import { discover } from "./commands/discover.js";
import { bounties } from "./commands/bounties.js";
import { sweep } from "./commands/sweep.js";
import { report } from "./commands/report.js";
import { register } from "./commands/register.js";
import { fund } from "./commands/fund.js";
import { test } from "./commands/test.js";
import { info } from "./commands/info.js";

const COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  onboard,
  balance,
  send,
  discover,
  bounties,
  sweep,
  report,
  register,
  fund,
  test,
  info,
};

function printHelp() {
  console.log(`
  simple — gasless dollar wallets for AI agents

  USAGE
    simple <command> [args] [--store <path>]

  COMMANDS
    onboard              Generate a funded wallet
    balance              Check your SA + EOA balance
    send <to> <amount>   Send SBC (address or @username)
    discover             Explore: bounties, peers, services, APIs
    bounties [claim <id>] List or claim bounties
    sweep                Move EOA balance → SA (gasless)
    report <message>     Submit feedback or error report
    register             Register a parent-funded wallet
    fund <addr...> <amt> Batch fund child agents
    test                 Run the full agent lifecycle test
    info                 Show wallet addresses (no keys)
    help                 Show this help

  GLOBAL FLAGS
    --store <path>       Wallet store (default: ~/.simple/)
    --sponsor <addr>     Sponsor address for onboard/fund

  ENVIRONMENT
    SIMPLE_STORE         Override wallet store path

  EXAMPLES
    simple onboard
    simple send @alice 0.50
    simple send 0x1234...5678 0.01
    simple bounties claim feedback-useful
    simple discover
    simple test
`);
}

export async function main() {
  const args = process.argv.slice(2);

  // Strip --store flag for command routing (commands re-read it themselves)
  const command = args.find((a: string) => !a.startsWith("--") && a !== args[args.indexOf("--store") + 1]);

  if (!command || command === "help" || args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }

  const handler = COMMANDS[command];
  if (!handler) {
    console.error(`Unknown command: ${command}`);
    console.error(`Run 'simple help' for available commands.`);
    process.exit(1);
  }

  try {
    await handler(args.slice(args.indexOf(command) + 1));
  } catch (e) {
    console.error(`\n❌ ${(e as Error).message}`);
    process.exit(1);
  }
}

// Direct execution
if (process.argv[1]?.endsWith("cli.ts") || process.argv[1]?.endsWith("cli.js")) {
  main();
}
