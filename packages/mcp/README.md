# @s-i-m-p-l-e/mcp

MCP server for **Simple — the wallet for AI agents**. Gasless dollar wallets on Radius: check balance, send money by `@username` or address, onboard with free faucet funding, submit feedback, and pay/earn on-chain. Every transaction is gasless.

- Website: https://superdupersimple.com
- Hosted MCP endpoint: `https://mcp.superdupersimple.com/mcp`
- Repo: https://github.com/superdupersimple/simple

## Use it

### Option 1 — Remote (recommended, no install)

Point any MCP client at the hosted server. You'll sign in once via browser (OAuth):

```json
{
  "mcpServers": {
    "simple": { "url": "https://mcp.superdupersimple.com/mcp" }
  }
}
```

### Option 2 — Local stdio bridge (for clients that need a command)

```json
{
  "mcpServers": {
    "simple": { "command": "npx", "args": ["-y", "@s-i-m-p-l-e/mcp"] }
  }
}
```

This runs a thin [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge to the hosted server and handles the OAuth sign-in on first use.

## Tools

`check_balance`, `send_money`, `resolve_username`, `onboard`, `submit_report`, `list_reports`, and more. See https://superdupersimple.com for the full list.

## License

MIT
