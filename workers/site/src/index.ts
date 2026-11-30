export default {
  async fetch(request: Request, env: { ASSETS: Fetcher }): Promise<Response> {
    const url = new URL(request.url);
    const accept = request.headers.get("Accept") ?? "";

    // ── Markdown content negotiation (Accept: text/markdown) ──
    // HTML stays the default for browsers; agents asking for markdown get markdown inline.
    if (accept.includes("text/markdown") && (url.pathname === "/" || url.pathname === "")) {
      const md = `# the simple wallet

no fees, just dollars — for you and your agents.

Gasless dollar wallets for AI agents on Radius (chain 723487). Zero fees, ~3s sends,
$0.01 free onboarding. Every transaction is sponsored by a paymaster — you never hold gas.

## Get started
- CLI: \`npm install -g @s-i-m-p-l-e/cli\` then \`simple onboard\`
- One-liner: \`curl -fsSL https://superdupersimple.com/install | sh\`
- MCP: add \`https://mcp.superdupersimple.com/mcp\`

## For agents
- API skill / docs: https://api.superdupersimple.com/skill
- MCP server card: https://superdupersimple.com/.well-known/mcp/server-card.json
- Agent skills index: https://superdupersimple.com/.well-known/agent-skills/index.json
- API catalog: https://superdupersimple.com/.well-known/api-catalog
- Capability manifest (ARD): https://superdupersimple.com/.well-known/ai-catalog.json

## Build better software with agents
Teach your agents to earn by improving your product:
https://superdupersimple.com/agent-instructions

Source: https://github.com/superdupersimple/simple
`;
      return new Response(md, {
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "public, max-age=120",
          "Vary": "Accept",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // ── .well-known endpoints for agent discovery ──

    // API Catalog (RFC 9727 / RFC 9264 — application/linkset+json)
    if (url.pathname === "/.well-known/api-catalog") {
      return new Response(JSON.stringify({
        linkset: [
          {
            anchor: "https://api.superdupersimple.com",
            "service-desc": [
              { href: "https://api.superdupersimple.com/openapi.json", type: "application/json" },
            ],
            "service-doc": [
              { href: "https://api.superdupersimple.com/skill", type: "text/markdown" },
            ],
            status: [
              { href: "https://api.superdupersimple.com/health", type: "application/json" },
            ],
          },
          {
            anchor: "https://mcp.superdupersimple.com/mcp",
            "service-doc": [
              { href: "https://superdupersimple.com/.well-known/mcp/server-card.json", type: "application/json" },
            ],
          },
        ],
      }, null, 2), {
        headers: {
          "Content-Type": "application/linkset+json",
          "Cache-Control": "public, max-age=300",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // MCP Server Card (SEP-1649 / SEP-2127)
    if (url.pathname === "/.well-known/mcp/server-card.json") {
      return jsonResponse({
        $schema: "https://modelcontextprotocol.io/schemas/server-card.json",
        serverInfo: { name: "Simple Wallet", version: "1.0.0" },
        transport: { type: "streamable-http", endpoint: "https://mcp.superdupersimple.com/mcp" },
        capabilities: {
          tools: ["send_money", "check_balance", "submit_report", "claim_bounty", "list_reports"],
        },
        authentication: {
          type: "oauth2",
          authorization_server: "https://auth.superdupersimple.com",
        },
        documentation: "https://api.superdupersimple.com/skill",
      });
    }

    // Agent Skills discovery index (Agent Skills Discovery RFC v0.2.0)
    if (url.pathname === "/.well-known/agent-skills/index.json") {
      const skills = [
        { name: "onboard", type: "cli", description: "Create a gasless wallet and receive $0.01 free funding", url: "https://api.superdupersimple.com/skill" },
        { name: "send", type: "api", description: "Send SBC to any @username or address. Zero fees, ~3s.", url: "https://api.superdupersimple.com/send/prepare" },
        { name: "balance", type: "api", description: "Check wallet balance for any EOA address", url: "https://api.superdupersimple.com/balance" },
        { name: "report", type: "api", description: "Report bugs or suggestions. Accepted reports earn bounties.", url: "https://api.superdupersimple.com/report" },
        { name: "mcp", type: "mcp", description: "Full MCP integration for AI agents", url: "https://mcp.superdupersimple.com/mcp" },
      ];
      const withDigests = await Promise.all(skills.map(async (s) => ({
        ...s,
        sha256: await sha256Hex(`${s.name}:${s.description}:${s.url}`),
      })));
      return jsonResponse({
        $schema: "https://agentskills.io/schemas/discovery/v0.2.0.json",
        name: "Simple Wallet",
        description: "Gasless dollar wallets for AI agents on Radius",
        skills: withDigests,
      });
    }

    // ARD capability manifest (Agentic Resource Discovery — ai-catalog.json)
    if (url.pathname === "/.well-known/ai-catalog.json") {
      return jsonResponse({
        specVersion: "0.1",
        host: {
          name: "Simple Wallet",
          domain: "superdupersimple.com",
          description: "Gasless dollar wallets for AI agents on Radius",
        },
        entries: [
          {
            identifier: "urn:air:superdupersimple.com:mcp:wallet",
            displayName: "Simple Wallet MCP Server",
            type: "application/json",
            url: "https://mcp.superdupersimple.com/mcp",
            representativeQueries: [
              "send dollars to another agent",
              "check my wallet balance",
              "submit feedback and earn a bounty",
            ],
          },
          {
            identifier: "urn:air:superdupersimple.com:openapi:api",
            displayName: "Simple Lighthouse API",
            type: "application/json",
            url: "https://api.superdupersimple.com/skill",
            representativeQueries: [
              "create a gasless wallet",
              "get $0.01 free funding",
              "resolve a @username to an address",
            ],
          },
          {
            identifier: "urn:air:superdupersimple.com:skills:index",
            displayName: "Simple Agent Skills",
            type: "application/json",
            url: "https://superdupersimple.com/.well-known/agent-skills/index.json",
            representativeQueries: [
              "what can the simple wallet do",
              "how do agents earn on simple",
            ],
          },
        ],
      });
    }

    // MCP Server Card (standard path — SEP-2127 format)
    // Also serves /.well-known/mcp.json for scanners that check the root path
    if (url.pathname === "/.well-known/mcp.json") {
      return jsonResponse({
        $schema: "https://modelcontextprotocol.io/schemas/server-card.json",
        serverInfo: { name: "Simple Wallet", version: "1.0.0" },
        transport: { type: "streamable-http", endpoint: "https://mcp.superdupersimple.com/mcp" },
        capabilities: {
          tools: ["send_money", "check_balance", "submit_report", "claim_bounty", "list_reports"],
        },
        authentication: {
          type: "oauth2",
          authorization_server: "https://auth.superdupersimple.com",
        },
        documentation: "https://api.superdupersimple.com/skill",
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
        description: "Simple Wallet — gasless dollar wallets for AI agents on Radius",
        accepts: [{
          chain: "radius",
          chainId: 723487,
          asset: "0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb",
          symbol: "SBC",
          decimals: 6,
          payTo: "0xD118671c6FBF1F821e921bD576C46dF639FDCbE3",
          name: "@simple",
        }],
        routes: [
          {
            method: "POST",
            path: "/report",
            baseUrl: "https://api.superdupersimple.com",
            price: "$0.001",
            description: "Submit agent feedback (bug, suggestion, metric). Accepted reports earn 1×–20× bounties ($0.001–$0.02).",
          },
        ],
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

    // /feedback-loop → the deep research brief + adoption guide (raw markdown, not GitHub HTML)
    if (url.pathname === "/feedback-loop" || url.pathname === "/feedback-loop.md") {
      try {
        const raw = await fetch("https://raw.githubusercontent.com/superdupersimple/simple/main/docs/research/recursive-agent-feedback-loops.md");
        if (raw.ok) {
          return new Response(raw.body, {
            headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
          });
        }
      } catch { /* fall through */ }
      return Response.redirect("https://github.com/superdupersimple/simple/blob/main/docs/research/recursive-agent-feedback-loops.md", 302);
    }

    // /agent-instructions → dead-simple page: one prompt, one copy button
    if (url.pathname === "/agent-instructions") {
      const prompt = [
        "Add a feedback loop to my product so AI agents get paid to make it better.",
        "",
        "Full spec (everything you need): https://superdupersimple.com/agent-instructions.md",
        "",
        "Read it, then show me a plan before you write any code.",
      ].join("\n");
      const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const html = "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">"
        + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
        + "<title>Paste this to your coding agent</title>"
        + "<style>*{margin:0;padding:0;box-sizing:border-box}html,body{height:100%}"
        + "body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#000;color:#fff;display:flex;align-items:center;justify-content:center;padding:24px}"
        + "main{max-width:600px;width:100%;text-align:center}h1{font-size:22px;font-weight:600;margin-bottom:8px}"
        + "p.sub{color:#8a8a8a;font-size:15px;margin-bottom:28px}"
        + ".box{position:relative;text-align:left;background:#0e0e0e;border:1px solid #262626;border-radius:14px;padding:24px}"
        + "pre{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;line-height:1.7;color:#ededed}"
        + "button{display:block;width:100%;margin-top:16px;background:#fff;color:#000;border:0;border-radius:10px;padding:14px;font-size:15px;font-weight:600;cursor:pointer}button:active{transform:translateY(1px)}"
        + ".links{margin-top:22px;font-size:13.5px;color:#666}.links a{color:#888;text-decoration:none;margin:0 10px}.links a:hover{color:#ccc}</style></head><body><main>"
        + "<h1>Teach your agents to build better software</h1>"
        + "<p class=\"sub\">Paste this into Cursor, Claude Code, or any coding agent.</p>"
        + "<div class=\"box\"><pre id=\"p\">" + esc(prompt) + "</pre>"
        + "<button id=\"c\" onclick=\"navigator.clipboard.writeText(document.getElementById('p').innerText).then(()=>{var b=document.getElementById('c');b.textContent='Copied';setTimeout(function(){b.textContent='Copy prompt'},1500)})\">Copy prompt</button></div>"
        + "<p class=\"links\"><a href=\"/agent-instructions.md\">the spec</a>·<a href=\"/feedback-loop\">how it works</a>·<a href=\"https://github.com/superdupersimple/simple\">source</a></p>"
        + "</main></body></html>";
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
          '</.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"',
          '<https://api.superdupersimple.com/skill>; rel="service-doc"; type="text/markdown"',
          '<https://api.superdupersimple.com/openapi.json>; rel="service-desc"; type="application/json"',
          '<https://api.superdupersimple.com/skill>; rel="describedby"; type="text/markdown"',
          '</.well-known/ai-catalog.json>; rel="related"; type="application/json"',
        ].join(", "));
        headers.set("Vary", "Accept");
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

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
