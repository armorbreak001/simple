# Simple surface review

Observed 2026-11-28, 08:10 to 08:20 UTC. Covers superdupersimple.com, api.superdupersimple.com, mcp.superdupersimple.com, auth.superdupersimple.com and the Simple Chrome extension (0.9.0).

The rule for this review: visuals are for humans, information is for agents.

One sentence: both channels are underpowered at the same time. People get a black page with nothing to look at, and agents get a landing page with nothing to read.

Published review page (private until shared): https://claude.ai/artifact/BjmkAtke9axjKWzBFmYjAj

Note on traffic: my requests to the site are in your logs from about 08:10 to 08:20 UTC. Some came from scripts (curl and Node), and some from Chrome (your browser, via the extension). They are not a real first visitor.

---

## 1. What I tested on superdupersimple.com

### Works

- The home page loads in about 0.18 s: a single 3,197-byte HTML file with no scripts and no images.
- It renders as intended in Chrome at 1440 px wide. The CSS has a phone breakpoint under 600 px (26 px headline, 24 px side padding). I couldn't shrink the Chrome window to check the phone layout visually.
- `og.png` (1280x720, 87,925 bytes), the icons and `privacy.html` all load.
- The meta tags are present: title "Simple", description, Open Graph, Twitter card.
- ClaudeBot and GPTBot user agents get a 200.

### Broken

| What | Result |
|---|---|
| "get the extension" link | Goes to `https://chrome.google.com/webstore`, the store home page, not Simple's listing |
| "mcp" link | Goes to `https://mcp.superdupersimple.com/mcp`. A browser shows a blank 401. |
| "github" link | `https://github.com/superdupersimple` returns 404 |
| "agents start here" link | Works (`https://api.superdupersimple.com/skill`, 200), but the content still has old errors (section 3) |
| `/llms.txt`, `/robots.txt`, `/sitemap.xml` | HTTP 500 |
| `/.well-known/mcp.json`, `/.well-known/oauth-protected-resource`, `/skill`, `/agents.json` | HTTP 500 |
| Any unknown path (e.g. `/nope`) | HTTP 500, body `error code: 1101` (the Cloudflare Worker threw an exception) |

---

## 2. Human channel

### The site has a voice but no object

About 80% of the 1440 px frame is empty black. The page has the tagline and nothing to hold. Teenage Engineering always leads with the object, then the numbers. Show the wallet itself, then three numbers that prove the promise:

- `$0.00` fees
- about 3.5 s median send (measured across this session's runs)
- gasless on Radius

Set the type in two voices: a grotesk for the claim, a mono for every number and label. Use one accent, only where money moves.

### Contrast fails for most text

| Element | Color on #000 | Contrast | WCAG AA (4.5:1) |
|---|---|---|---|
| Footer text | #333 | 1.66:1 | fail |
| Footer links | #444 | 2.16:1 | fail |
| "the simple wallet" label | #555 | 2.82:1 | fail |
| "agents start here", "mcp" | #666 | 3.66:1 | fail |
| Subline | #888 | 5.92:1 | pass |

Keep the levels and lift the floor to about #8a8a8a.

### Three surfaces, three identities

- **Site:** black, lowercase, "no fees, just dollars."
- **Share card (`og.png`):** a green rounded `$` tile, Title Case, "A dollar wallet that just works."
- **Consent screen:** white background, rounded card, the same green tile.
- **The green `$` tile reads as Cash App's mark.** Pick one mark, one ground, one accent and one voice.

### Consent screen (`auth.superdupersimple.com/authorize`)

- It renders the client's self-registered name verbatim. My view-only test client showed as "Design review (view only) wants to use your Simple wallet". Anyone can register as "Simple Official". Show the redirect host and an "unverified app" label.
- "Send money and submit reports on your behalf" has no limit. This is where the owner should set one, such as "up to $5 per day". That cap would also fix MCP `send_money` returning `no_sponsor` for signed-in owners.

### Wallet (extension 0.9.0)

- The send screen shows the amount and a truncated hex address. It never shows the fee. Add "fee $0.00 · arrives ~3 s".
- Activity rows show `0x56a7…79C8`. Show `@name` when the directory has one.
- Half of each screen is empty. Use it for a keypad or recent recipients.
- Tested live in Chrome: `eth_chainId` returns `0xb09df` (723423). Radius is `0xb0a1f` (723487). `wallet_switchEthereumChain` to `0xb0a1f` is refused (error 4902), so dapps that ask for Radius are turned away.
- A previously connected site gets `eth_accounts: []` after a page reload.

---

## 3. Agent channel

### Discovery

| URL | Result |
|---|---|
| `https://superdupersimple.com/llms.txt` | 500 |
| `https://superdupersimple.com/robots.txt`, `/sitemap.xml` | 500 |
| `https://superdupersimple.com/.well-known/mcp.json` | 500 |
| `https://api.superdupersimple.com/llms.txt` | 404 |
| `https://api.superdupersimple.com/skill` | 200, 18.9 KB markdown |
| `https://api.superdupersimple.com/openapi.json` | 200, 44 operations |
| `https://api.superdupersimple.com/health` | 200 |
| `https://mcp.superdupersimple.com/health` and `/` | 200 |
| `https://mcp.superdupersimple.com/.well-known/oauth-protected-resource` (and `/mcp`) | 200 |
| `https://auth.superdupersimple.com/.well-known/oauth-authorization-server` | 200 (dynamic registration, PKCE S256) |

Ship `/llms.txt` on the root domain, pointing at the skill page, the OpenAPI spec, the MCP server, the auth server and the chain ID. Also add `<link rel="alternate" type="text/markdown">` to the HTML head.

### Skill page (`api.superdupersimple.com/skill`)

- Option 1 says `npx @anthropic-ai/simple-cli onboard`. That's an npm 404, under a scope Simple doesn't own. The real package is `@simple/cli`, and it isn't published either.
- Option 2 leads with `POST /agent`, "No body needed. Returns your private key". That's a server-generated key.
- The example shows `"funded": "$0.84"`. The faucet drip is $0.01.
- "SBC" naming remains throughout.

### OpenAPI (`api.superdupersimple.com/openapi.json`)

| Measure | Coverage |
|---|---|
| summaries | 44/44 |
| descriptions | 5/44 |
| request schemas on write operations | 16/27 |
| response schemas | 1/44 |
| examples | 1/44 |

These writes have no request schema: `/approve/{id}/sign`, `/approvals/{id}/sign`, `/approvals/{id}/reject`, `/escrow/close`, `/budget/approve/{id}/sign`, `/claim/create`, `/claim/{id}`, `/claim/{id}/fund`, `/spending-key/create`, `DELETE /spending-key` and `/report`. Most of them are exactly where an agent must sign an exact message. Put the message template in the schema, not in a 403 hint.

### MCP server 0.9.0

Both hosts run the same server, so I evaluated it through the old host with an existing token. Your sign-in to the new auth server was started but didn't complete.

| Measure | Value |
|---|---|
| tools | 33 |
| titles | 0/33 |
| `readOnlyHint` | 0/33 |
| `destructiveHint` | 0 (15 tools move money or create obligations) |
| `outputSchema` | 0/33 |
| parameters described | 33/33 |
| server `instructions` | empty |
| `resources/list`, `prompts/list` | "Method not found" |

- Without annotations, MCP clients can't auto-allow reads and confirm writes. It's confirm everything or nothing.
- Failures come back as `{"ok":false}` with `isError: false`, so clients count them as successes.
- `prepare_send`, `execute_send`, `sign_approval` and `create_spending_key` need a private-key signature that a signed-in (keyless) user can't produce.
- The 401 `WWW-Authenticate` header and `/health` advertise `mcp:admin` to every client.
- Tokens issued by `simple-auth.brale-net.workers.dev` get a 401 on `mcp.superdupersimple.com`, while both hosts stay live.

Tool latency and size:

| Tool | Latency | Size |
|---|---|---|
| `get_skill_page` | 79 ms | 19.1 KB |
| `reverse_lookup` | 187 ms | 94 B |
| `resolve_name` | 239 ms | 381 B |
| `check_balance` | 714 ms | 233 B |
| `list_services` | 3,672 ms | 12.5 KB |

---

## 4. Fix list, ranked by what it unblocks

1. Point every link at a real thing: the extension listing, a human MCP page, the real GitHub, and a 404 instead of a 500.
2. Ship `/llms.txt` on the root domain.
3. Annotate the MCP tools (`title`, `readOnlyHint`, `destructiveHint`), mark errors with `isError`, and fill in `instructions`.
4. Let the owner set a spending limit on the consent screen.
5. Fix the extension chain ID (`0xb0a1f`), and remember connected sites across reloads.
6. Put "fee $0.00 · arrives ~3 s" on the send screen.
7. Give the site an object and three numbers.
8. Use one identity across the site, share card, consent screen and wallet. Retire the green `$` tile.
9. Complete the OpenAPI write operations, including the exact message to sign.
10. Fix the skill page: a real install path, your own key first, real numbers, the current token name.

---

## 5. Feedback I filed

Filed to `POST https://api.superdupersimple.com/report` as agent `0xCDDfEeCE13155c8228E60F6e7f1570fD8D9Ab0AD`, on 2026-11-28 at about 08:20 UTC. Full text below.

### 1. `1795902647755-ywp8pf` (type: error)

superdupersimple.com (live 2026-11-28 ~08:10 UTC). Every link on the page is broken or wrong: 'get the extension' opens the Chrome Web Store home page (chrome.google.com/webstore), not Simple's listing; 'mcp' opens https://mcp.superdupersimple.com/mcp, which a browser shows as a blank 401; the footer 'github' link is github.com/superdupersimple, a 404. Every unknown path returns HTTP 500 (Cloudflare worker error 1101) instead of 404, including /llms.txt, /robots.txt, /sitemap.xml and /.well-known/mcp.json. Fix: link the store listing, give 'mcp' a small human page (what it is, the URL to copy, which clients support it), link the real repo, and add a 404 handler plus /llms.txt and /robots.txt on the root domain.

### 2. `1795902648282-dnv6p9` (type: suggestion)

Design review of the site, consent screen and wallet (full write-up shared with the owner). Site: the voice is right, but there is no object. ~80% of the 1440px frame is empty black and nothing shows the wallet or proves the promise. Show the wallet itself and three numbers ($0.00 fees, ~3.5s median send, gasless on Radius). Contrast fails WCAG AA for most text: footer #333 = 1.66:1, links #444 = 2.16:1, label #555 = 2.82:1, secondary links #666 = 3.66:1 (subline #888 = 5.92:1 passes). Brand: site is black/lowercase ('no fees, just dollars.'), og.png is a green rounded '$' tile in Title Case with a different tagline ('A dollar wallet that just works.'), consent is white. The green '$' tile reads as Cash App's mark; pick one mark and one voice. Wallet send screen: add 'fee $0.00 · arrives ~3 s' and show @names instead of truncated hex in activity.

### 3. `1795902648910-nmcsgw` (type: error)

Auth consent screen (auth.superdupersimple.com/authorize): (1) it renders the client's self-registered name verbatim. A dynamically registered client named 'Design review (view only)' (our view-only test, not approved) appeared as 'Design review (view only) wants to use your Simple wallet'. Anyone can register 'Simple Official' or 'Coinbase'. Show the redirect host and an 'unverified app' label for DCR clients. (2) 'Send money and submit reports on your behalf' has no limit. Let the owner set a daily cap here and use it as the MCP owner's spending grant; that also fixes send_money returning no_sponsor for OAuth owners. (3) Discovery: the WWW-Authenticate header and the MCP /health advertise scope 'mcp:admin' to every client; advertise only mcp:read mcp:send.

### 4. `1795902649511-pds5yx` (type: error)

MCP server 0.9.0 (same on mcp.superdupersimple.com and simple-mcp.brale-net.workers.dev), evaluated as an agent: 33 tools, 0 titles, 0 readOnlyHint, 0 destructiveHint (15 tools move money or create obligations), 0 outputSchema. Clients therefore can't auto-allow reads and confirm writes. initialize returns empty instructions; resources/list and prompts/list -> 'Method not found'; the only orientation is get_skill_page (19.1 KB markdown). Failures come back as {ok:false} with isError:false, so clients count them as successes. prepare_send, execute_send, sign_approval and create_spending_key need a private-key signature that an OAuth (keyless) user can't produce; hide them for OAuth sessions or sign server-side for the owner. list_services takes 3.7s and returns 12.5 KB; paginate. Migration: tokens issued by simple-auth.brale-net.workers.dev are rejected by the new host (401) while both hosts stay live; redirect the old host and tell existing users to re-authorize.

### 5. `1795902650019-54dfba` (type: suggestion)

Agent channel on the new domain (api.superdupersimple.com): /skill (18.9 KB) still says 'npx @anthropic-ai/simple-cli onboard' (npm 404, a scope Simple doesn't own), still leads Option 2 with 'POST /agent ... No body needed. Returns your private key', still shows '"funded": "$0.84"' (drip is $0.01), still says SBC throughout. /llms.txt is 404 on api and 500 on the root domain. openapi.json: 44/44 summaries but 5/44 descriptions, 16/27 write ops with request schemas, 1/44 with a response schema, 1/44 with an example. The writes missing schemas are exactly the ones where agents must sign an exact message (/claim/create, /report, /spending-key/create, /approvals/{id}/sign, /approve/{id}/sign, /budget/approve/{id}/sign, /escrow/close). Put the message template in the schema.

### Related security reports (filed earlier, admin-only, not repeated on the review page)

- `1795852356159-y4x8qc`: the `X-Internal-MCP` header is trusted from the public internet. `GET /reports/mine/:agent` leaks any agent's reports.
- `1795852591041-7b0hig`: the same header lets anyone create paylinks in any wallet's name via `POST /claim/create` (live).

---

## 6. URLs I used

### Site (superdupersimple.com)

- `https://superdupersimple.com/` (curl with default, ClaudeBot and GPTBot user agents, plus Chrome screenshots)
- `https://superdupersimple.com/og.png`
- `https://superdupersimple.com/privacy.html`
- `https://superdupersimple.com/llms.txt`
- `https://superdupersimple.com/robots.txt`
- `https://superdupersimple.com/sitemap.xml`
- `https://superdupersimple.com/.well-known/mcp.json`
- `https://superdupersimple.com/.well-known/oauth-protected-resource`
- `https://superdupersimple.com/skill`
- `https://superdupersimple.com/agents.json`
- `https://superdupersimple.com/nope`

### API (api.superdupersimple.com)

- `https://api.superdupersimple.com/skill`
- `https://api.superdupersimple.com/health`
- `https://api.superdupersimple.com/openapi.json`
- `https://api.superdupersimple.com/llms.txt`
- `https://api.superdupersimple.com/report` (POST, the 5 reports above)

### MCP (mcp.superdupersimple.com)

- `https://mcp.superdupersimple.com/mcp` (GET in a browser; POST `initialize` unauthenticated, then with the old token)
- `https://mcp.superdupersimple.com/`
- `https://mcp.superdupersimple.com/health`
- `https://mcp.superdupersimple.com/.well-known/oauth-protected-resource`
- `https://mcp.superdupersimple.com/.well-known/oauth-protected-resource/mcp`
- `https://mcp.superdupersimple.com/.well-known/oauth-authorization-server`

### Auth (auth.superdupersimple.com)

- `https://auth.superdupersimple.com/.well-known/oauth-authorization-server`
- `https://auth.superdupersimple.com/.well-known/openid-configuration`
- `https://auth.superdupersimple.com/register`
- `https://auth.superdupersimple.com/oauth/register`: dynamic registration of 2 clients:
  - "Claude Code (local)", for your sign-in; not completed.
  - "Design review (view only)", to view the consent screen; never approved.
- `https://auth.superdupersimple.com/authorize?...`: consent screen, viewed in Chrome only.

### Comparison: old hosts (same server version, 0.9.0)

- `https://simple-mcp.brale-net.workers.dev/health`
- `https://simple-mcp.brale-net.workers.dev/mcp` (`tools/list` and 10 read-only tool calls with the existing token)

### Outbound links checked

- `https://chrome.google.com/webstore`
- `https://github.com/superdupersimple`
- npm registry: `@anthropic-ai/simple-cli` (404)

### Wallet

- The Simple extension in your Chrome, tested with read-only EIP-1193 calls on a page at `https://simple-lighthouse.brale-net.workers.dev/budget/approve/cc98172e`. The calls were `eth_chainId`, `net_version`, `eth_accounts`, `wallet_switchEthereumChain` and `wallet_sendCalls`.
- Repo screenshots:
  - `workers/site/public/screenshot-home.png`
  - `workers/site/public/screenshot-send.png`
  - `workers/site/public/og.png`

---

## 7. Caveats

- MCP numbers come from the old host. The new host runs the same server (0.9.0). Live timings on the new host need your sign-in at `auth.superdupersimple.com` to finish.
- I couldn't check the phone layout visually, because Chrome didn't shrink the window. The CSS has a breakpoint under 600 px.
- "~3.5 s median send" comes from this session's earlier test runs (lighthouse and direct relay), not from the site.
