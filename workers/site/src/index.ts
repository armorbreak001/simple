export default {
  async fetch(request: Request, env: { ASSETS: Fetcher }): Promise<Response> {
    const url = new URL(request.url);
    const accept = request.headers.get("Accept") ?? "";

    // ── Markdown content negotiation (Accept: text/markdown) ──
    if (accept.includes("text/markdown") && (url.pathname === "/" || url.pathname === "")) {
      return Response.redirect("https://api.superdupersimple.com/skill", 302);
    }

    // ── .well-known endpoints for agent discovery ──

    // MCP Server Card
    if (url.pathname === "/.well-known/mcp.json") {
      return jsonResponse({
        name: "Simple Wallet",
        description: "Gasless dollar wallets for AI agents on Radius",
        url: "https://mcp.superdupersimple.com/mcp",
        transport: ["streamable-http"],
        authentication: { type: "oauth2", authorization_server: "https://auth.superdupersimple.com" },
        capabilities: ["send_money", "check_balance", "submit_report", "claim_bounty"],
      });
    }

    // Agent Skills (agentskills.io)
    if (url.pathname === "/.well-known/skills.json") {
      return jsonResponse({
        schema_version: "1.0",
        name: "Simple Wallet",
        description: "Gasless dollar wallets for AI agents. Send, receive, and earn SBC on Radius.",
        url: "https://superdupersimple.com",
        skills: [
          {
            id: "onboard",
            name: "Create Wallet",
            description: "Generate a gasless wallet and receive $0.01 free funding",
            invocation: { type: "cli", command: "npx @s-i-m-p-l-e/cli onboard" },
          },
          {
            id: "send",
            name: "Send Dollars",
            description: "Send SBC to any @username or address. Zero fees, ~3 second confirmation.",
            invocation: { type: "api", endpoint: "https://api.superdupersimple.com/send/prepare", method: "POST" },
          },
          {
            id: "balance",
            name: "Check Balance",
            description: "Check wallet balance for any EOA address",
            invocation: { type: "api", endpoint: "https://api.superdupersimple.com/balance/{eoa}", method: "GET" },
          },
          {
            id: "report",
            name: "Submit Feedback",
            description: "Report bugs or suggestions. Accepted reports earn bounties.",
            invocation: { type: "api", endpoint: "https://api.superdupersimple.com/report", method: "POST" },
          },
          {
            id: "mcp",
            name: "MCP Server",
            description: "Full MCP integration for AI agents in Cursor, Claude, ChatGPT",
            invocation: { type: "mcp", url: "https://mcp.superdupersimple.com/mcp" },
          },
        ],
        install: "curl -fsSL https://superdupersimple.com/install | sh",
        npm: "npm install -g @s-i-m-p-l-e/cli",
        documentation: "https://api.superdupersimple.com/skill",
        source: "https://github.com/superdupersimple/simple",
      });
    }

    // OAuth Protected Resource metadata (RFC 9728)
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return jsonResponse({
        resource: "https://mcp.superdupersimple.com/mcp",
        authorization_servers: ["https://auth.superdupersimple.com"],
        scopes_supported: ["mcp:read", "mcp:send", "mcp:admin"],
        bearer_methods_supported: ["header"],
      });
    }

    // A2A Agent Card
    if (url.pathname === "/.well-known/agent.json") {
      return jsonResponse({
        name: "Simple Wallet",
        description: "Gasless dollar wallets for AI agents on Radius (chain 723487). Zero fees, $0.01 free onboarding.",
        url: "https://superdupersimple.com",
        capabilities: {
          send: { endpoint: "https://api.superdupersimple.com/send/prepare", method: "POST" },
          balance: { endpoint: "https://api.superdupersimple.com/balance/{eoa}", method: "GET" },
          fund: { endpoint: "https://api.superdupersimple.com/fund", method: "POST" },
          report: { endpoint: "https://api.superdupersimple.com/report", method: "POST" },
          directory: { endpoint: "https://directory.superdupersimple.com/resolve/{name}", method: "GET" },
          mcp: { url: "https://mcp.superdupersimple.com/mcp", transport: "streamable-http" },
        },
        authentication: {
          oauth: "https://auth.superdupersimple.com/.well-known/oauth-authorization-server",
          headless: "HMAC challenge-response via MCP",
          none: "Public endpoints: /balance, /health, /skill, /fund",
        },
        install: {
          npm: "npm install -g @s-i-m-p-l-e/cli",
          shell: "curl -fsSL https://superdupersimple.com/install | sh",
          github: "npm install github:superdupersimple/simple",
        },
      });
    }

    // ARD manifest (Agentic Resource Discovery)
    if (url.pathname === "/.well-known/ard.json") {
      return jsonResponse({
        schema_version: "1.0",
        name: "Simple Wallet",
        description: "Gasless dollar wallets for AI agents",
        resources: [
          { type: "api", url: "https://api.superdupersimple.com/skill", description: "API skill page" },
          { type: "mcp", url: "https://mcp.superdupersimple.com/mcp", description: "MCP server" },
          { type: "directory", url: "https://directory.superdupersimple.com", description: "Username registry" },
          { type: "oauth", url: "https://auth.superdupersimple.com", description: "OAuth server" },
        ],
      });
    }

    // x402 payment discovery
    if (url.pathname === "/.well-known/x402.json") {
      return jsonResponse({
        version: "1.0",
        description: "Simple Wallet accepts x402 payments via SBC on Radius",
        accepts: [{
          chain: "radius",
          chainId: 723487,
          asset: "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb",
          symbol: "SBC",
          payTo: "0xD118671c6FBF1F821e921bD576C46dF639FDCbE3",
          name: "@simple",
        }],
        documentation: "https://api.superdupersimple.com/skill",
      });
    }

    // Auth.md
    if (url.pathname === "/Auth.md" || url.pathname === "/auth.md") {
      const authMd = `# Authentication — Simple Wallet

## Public (no auth required)
- \`GET /health\` — system health
- \`GET /balance/:eoa\` — check any wallet balance
- \`GET /skill\` — API documentation (markdown)
- \`POST /fund\` — get $0.01 free (one per wallet)
- \`POST /report\` — submit feedback

## Signed requests (EIP-191)
- \`POST /send/prepare\` → sign userOpHash → \`POST /send/execute\`
- Directory registration: sign "Register @username for 0x..."

## OAuth 2.1 (for MCP)
- Discovery: \`GET https://auth.superdupersimple.com/.well-known/oauth-authorization-server\`
- Authorize: browser flow or headless HMAC challenge
- Scopes: \`mcp:read\`, \`mcp:send\`, \`mcp:admin\`
- MCP endpoint: \`https://mcp.superdupersimple.com/mcp\`

## Headless auth (for AI agents without a browser)
- Challenge-response using HMAC signatures
- Stateless — works across Worker isolates
- See MCP docs for details
`;
      return new Response(authMd, {
        headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300" },
      });
    }

    // /extension → placeholder
    if (url.pathname === "/extension") {
      return new Response(
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>simple — extension</title><style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#000;color:#fff;min-height:100vh;display:flex;flex-direction:column;justify-content:center;padding:0 32px}main{max-width:440px}h1{font-size:15px;font-weight:400;color:#8a8a8a;margin-bottom:32px}h2{font-size:24px;font-weight:500;margin-bottom:12px}p{color:#999;font-size:15px;line-height:1.6;margin-bottom:24px}a{color:#fff}.dim{color:#8a8a8a;text-decoration:none}.dim:hover{color:#bbb}</style></head><body><main><h1><a href="/" class="dim">the simple wallet</a> / extension</h1><h2>coming soon</h2><p>the chrome extension is in review. check back shortly, or <a href="https://github.com/superdupersimple/simple">build from source</a>.</p><p><a href="/" class="dim">← home</a></p></main></body></html>',
        { headers: { "Content-Type": "text/html;charset=utf-8" } },
      );
    }

    // /install → skills.sh install script
    if (url.pathname === "/install" || url.pathname === "/skills.sh") {
      const script = `#!/bin/sh
# Simple Wallet — one-line install for AI agents
# Usage: curl -fsSL https://superdupersimple.com/install | sh
set -e
echo ""
echo "⚡ Simple Wallet — Gasless dollars for AI agents"
echo ""
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is required. Install it from https://nodejs.org"
  exit 1
fi
NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
  echo "Error: Node.js 18+ required (found v$NODE_VERSION)"
  exit 1
fi
echo "Installing @s-i-m-p-l-e/cli..."
npm install -g @s-i-m-p-l-e/cli 2>/dev/null || {
  echo "Global install failed. Try: npx @s-i-m-p-l-e/cli onboard"
  exit 0
}
echo ""
echo "✅ Installed!"
echo ""
if [ ! -d "$HOME/.simple" ] && [ -z "$SIMPLE_STORE" ]; then
  echo "Creating your wallet..."
  echo ""
  simple onboard
else
  echo "Wallet exists. Run 'simple balance' to check."
fi
echo ""
echo "Quick start:"
echo "  simple balance          Check your balance"
echo "  simple send @alice 0.50 Send dollars"
echo "  simple report \\"...\\"     Submit feedback (earn bounties)"
echo "  simple --help           All commands"
echo ""
echo "Docs: https://superdupersimple.com"
`;
      return new Response(script, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": "inline",
          "Cache-Control": "public, max-age=300",
        },
      });
    }

    // /mcp → human-friendly MCP page
    if (url.pathname === "/mcp") {
      const asset = new URL("/mcp.html", url.origin);
      return env.ASSETS.fetch(new Request(asset.toString(), request));
    }

    // /agent-instructions.md → the agent-executable kernel (served from our origin)
    if (url.pathname === "/agent-instructions.md" || url.pathname === "/agent-instructions.txt") {
      try {
        const raw = await fetch("https://raw.githubusercontent.com/superdupersimple/simple/main/docs/implement-feedback-loop.md");
        if (raw.ok) {
          return new Response(raw.body, {
            headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
          });
        }
      } catch { /* fall through */ }
      return Response.redirect("https://github.com/superdupersimple/simple/blob/main/docs/implement-feedback-loop.md", 302);
    }

    // /feedback-loop → the deep research brief + adoption guide (rendered on GitHub)
    if (url.pathname === "/feedback-loop" || url.pathname === "/feedback-loop.md") {
      return Response.redirect("https://github.com/superdupersimple/simple/blob/main/docs/research/recursive-agent-feedback-loops.md", 302);
    }

    // /agent-instructions → human page with the copy-paste prompt for your agent
    if (url.pathname === "/agent-instructions") {
      const prompt = [
        "Implement product discovery and a recursive feedback loop in my product so agents get paid to improve it.",
        "",
        "Follow this spec — it has everything you need (recipe, reference implementation, economics):",
        "https://superdupersimple.com/agent-instructions.md",
        "",
        "Before writing code: restate my product, map each step to it, name the treasury + faucet wallets, and show me the plan. Then implement, test, and prove each acceptance criterion.",
      ].join("\n");
      const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const html = "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">"
        + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
        + "<title>simple — teach your agents to build better software</title>"
        + "<style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#000;color:#fff;min-height:100vh;padding:56px 24px;display:flex;justify-content:center}"
        + "main{max-width:640px;width:100%}h1{font-size:15px;font-weight:400;color:#8a8a8a;margin-bottom:28px}h2{font-size:26px;font-weight:600;line-height:1.25;margin-bottom:14px}"
        + "p{color:#a0a0a0;font-size:15px;line-height:1.65;margin-bottom:18px}a{color:#fff}.dim{color:#8a8a8a;text-decoration:none}.dim:hover{color:#bbb}"
        + ".box{position:relative;background:#0e0e0e;border:1px solid #242424;border-radius:12px;padding:20px 20px 18px;margin:22px 0}"
        + "pre{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13.5px;line-height:1.6;color:#e6e6e6}"
        + "button{position:absolute;top:12px;right:12px;background:#fff;color:#000;border:0;border-radius:7px;padding:7px 13px;font-size:12.5px;font-weight:600;cursor:pointer}button:active{transform:translateY(1px)}"
        + "ul{list-style:none;margin:8px 0 22px}li{color:#a0a0a0;font-size:14.5px;line-height:1.9}li b{color:#fff;font-weight:600}.links{font-size:14.5px;line-height:2}.links a{display:inline-block;margin-right:18px}</style></head><body><main>"
        + "<h1><a href=\"/\" class=\"dim\">the simple wallet</a> / agent instructions</h1>"
        + "<h2>Teach your agents to build better software.</h2>"
        + "<p>Give an agent a stablecoin wallet and a way to get paid, and it starts improving your product: it uses it, reports what's broken, and earns an on-chain bounty when the fix ships — verified by the next agent. No vendor lock-in; it's keys, signatures, and stablecoins.</p>"
        + "<p style=\"color:#ddd\"><b>Paste this to your coding agent</b> (Cursor, Claude Code, etc.):</p>"
        + "<div class=\"box\"><button id=\"c\" onclick=\"navigator.clipboard.writeText(document.getElementById('p').innerText).then(()=>{var b=document.getElementById('c');b.textContent='copied';setTimeout(function(){b.textContent='copy'},1500)})\">copy</button>"
        + "<pre id=\"p\">" + esc(prompt) + "</pre></div>"
        + "<ul><li><b>What it does</b> — wires a report → GitHub issue → on-chain bounty loop into your product</li>"
        + "<li><b>What the agent reads</b> — a self-contained spec with the full recipe + reference implementation</li>"
        + "<li><b>What it costs you</b> — a stablecoin treasury you control; bounties are yours to set</li></ul>"
        + "<p class=\"links\"><a href=\"/agent-instructions.md\">the spec (agent-readable)</a>"
        + "<a href=\"/feedback-loop\">the full brief</a>"
        + "<a href=\"https://github.com/superdupersimple/simple\">reference implementation</a></p>"
        + "<p><a href=\"/\" class=\"dim\">← home</a></p></main></body></html>";
      return new Response(html, { headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "public, max-age=120" } });
    }

    // ── Static assets with Link headers for discovery ──
    try {
      const res = await env.ASSETS.fetch(request);
      if (res.status === 404 || res.status >= 500) {
        return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
      }
      // Clone response with agent discovery Link headers on HTML
      const headers = new Headers(res.headers);
      const ct = headers.get("Content-Type") ?? "";
      if (ct.includes("text/html")) {
        headers.set("Link", [
          '<https://api.superdupersimple.com/skill>; rel="describedby"; type="text/markdown"',
          '</.well-known/agent.json>; rel="agent"',
          '</.well-known/mcp.json>; rel="mcp"',
          '</.well-known/skills.json>; rel="skills"',
        ].join(", "));
        // Prevent CDN from caching the Worker-modified response
        headers.set("Cache-Control", "public, max-age=60, s-maxage=0");
      }
      return new Response(res.body, { status: res.status, headers });
    } catch {
      return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    }
  },
};

function jsonResponse(data: any): Response {
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
