# Chain-Agnostic Wallet Architecture: Research & Patterns

> **Goal**: A wallet shell with ZERO built-in chain integrations — UI, vault, and key storage are core; all chain-specific logic is externalized via plugins/modules.
>
> Research date: November 2026

---

## Table of Contents

1. [MetaMask Snaps](#1-metamask-snaps)
2. [CAIP Standards](#2-caip-standards)
3. [WalletConnect v2 Multi-Chain](#3-walletconnect-v2-multi-chain)
4. [Keyring API / Account Snaps](#4-keyring-api--account-snaps)
5. [Dynamic Module Loading](#5-dynamic-module-loading)
6. [JSON-RPC as Universal Transport](#6-json-rpc-as-universal-transport)
7. [EIP-6963 Multi-Injected Provider](#7-eip-6963-multi-injected-provider)
8. [Cosmos IBC / Cross-Chain Messaging](#8-cosmos-ibc--cross-chain-messaging)
9. [Chain-Agnostic Wallet Frameworks](#9-chain-agnostic-wallet-frameworks)
10. [Blockchain RPC Gateway Patterns](#10-blockchain-rpc-gateway-patterns)
11. [Synthesis: Architecture for NotSoSimple](#11-synthesis-architecture-for-notsosimple)

---

## 1. MetaMask Snaps

### What It Is

MetaMask Snaps is an open-source plugin system that allows third-party developers to extend MetaMask with new capabilities — including support for entirely new blockchain networks. A Snap is a JavaScript program that runs in an **isolated, sandboxed execution environment** inside the MetaMask extension.

### How It Works

**Architecture:**
- Snaps run in a **SES (Secure EcmaScript)** sandbox — an isolated JavaScript environment with no DOM access, no network access by default, and no access to MetaMask's internal state unless explicitly granted via permissions
- Each Snap declares required permissions in `snap.manifest.json`
- Communication is entirely via **JSON-RPC** message passing between the Snap, MetaMask core, and dApps

**Adding a New Chain:**
1. **Key derivation**: Snap uses `snap_getBip32Entropy`, `snap_getBip44Entropy`, or `snap_getEntropy` to derive chain-specific keys from the user's existing recovery phrase — *without ever accessing the phrase itself*
2. **Account creation**: Snap creates accounts for the target chain and notifies MetaMask via `emitSnapKeyringEvent(KeyringEvent.AccountCreated, { account })`
3. **Transaction handling**: Snap implements chain-specific transaction construction, signing, and broadcasting
4. **UI**: Snap can display custom UI via dialogs, transaction insights, and a home page within MetaMask

**Multichain API (2026):**
As of January 2026, Snaps gained first-class **Multichain API** support via `endowment:multichain-provider`. This routes CAIP-25 session requests through a dedicated `metamask-multichain-provider` substream:

```typescript
// Snap manifest
{ "initialPermissions": { "endowment:multichain-provider": {} } }

// Snap code — create a cross-chain session
const session = await snap.request({
  method: 'wallet_createSession',
  params: {
    scopes: {
      'eip155': { methods: ['eth_sendTransaction', 'personal_sign'], notifications: ['accountsChanged'] },
      'solana': { methods: ['signTransaction', 'signMessage'], notifications: [] }
    }
  }
});

// Invoke a method on a specific chain
const result = await snap.request({
  method: 'wallet_invokeMethod',
  params: {
    chainId: 'eip155:1',
    request: { method: 'eth_getBalance', params: ['0xabc...', 'latest'] }
  }
});
```

**Lifecycle:**
- Snaps wake on incoming JSON-RPC requests and sleep when idle (30s without request)
- Killed if a request takes >60s
- Users can enable/disable Snaps from MetaMask settings
- All Snaps that derive keys **must undergo security audit** before listing

### Maturity

✅ **Production-ready**. Snaps shipped in MetaMask extension (not mobile yet). Active ecosystem with Starknet, Cosmos, Bitcoin, Solana snaps. Multichain API merged January 2026.

### How NotSoSimple Could Use It

The Snaps architecture is the **primary inspiration** for NotSoSimple's plugin model:
- **Adopt the permission-based sandbox model** — chain plugins declare what they need, the wallet core grants access
- **JSON-RPC as the plugin interface** — all communication between wallet shell and chain plugins via JSON-RPC messages
- **BIP-based key derivation API** — plugins request entropy/keys for their chain's coin type, never see the master seed
- **Lifecycle management** — plugins are loaded on demand, idle-killed, can be enabled/disabled
- Unlike MetaMask, NotSoSimple can be chain-agnostic **from day zero** rather than retrofitting

---

## 2. CAIP Standards (Chain Agnostic Improvement Proposals)

### What They Are

CAIPs are community-driven standards from the [Chain Agnostic Standards Alliance (CASA)](https://standards.chainagnostic.org/) that define universal identifiers and protocols for cross-chain interoperability.

### Key Standards

#### CAIP-2: Blockchain ID Specification (Status: **Final**)

Universal way to identify any blockchain:

```
chain_id = namespace + ":" + reference

Examples:
  eip155:1          → Ethereum mainnet
  eip155:137        → Polygon
  solana:5eykt4...  → Solana mainnet
  bip122:000000...  → Bitcoin mainnet
  cosmos:cosmoshub-4 → Cosmos Hub
  tron:mainnet      → TRON
```

- `namespace`: 3-8 chars, describes the ecosystem (e.g., `eip155`, `solana`, `cosmos`, `bip122`)
- `reference`: 1-32 chars, identifies the specific chain within that namespace

#### CAIP-10: Account ID Specification (Status: **Final**)

Universal way to identify an account on any chain:

```
account_id = chain_id + ":" + account_address

Examples:
  eip155:1:0xab16a96d359eC26a11e2C2b3d8f8B8942d5Bfcdb
  solana:5eykt4...:7S3P4HxJpyyigGzodYwHtCxZyUQe9JiBMHyLWjsc
  cosmos:cosmoshub-4:cosmos1t2uflqwqe0fsj0shcfkrvpukewcw40yjj6hdc0
```

#### CAIP-25: Wallet Create Session (Status: **Review**)

Chain-agnostic session authorization ("handshake") between dApps and wallets:

```typescript
// dApp proposes session
{
  method: "wallet_createSession",
  params: {
    scopes: {
      "eip155:1": {
        methods: ["eth_sendTransaction", "personal_sign"],
        notifications: ["accountsChanged", "chainChanged"],
        accounts: ["eip155:1:0xab16..."]
      },
      "solana:5eykt4...": {
        methods: ["signTransaction"],
        notifications: [],
        accounts: ["solana:5eykt4...:7S3P4H..."]
      }
    }
  }
}

// Wallet responds with approved scopes (may be subset)
// Session can be queried (wallet_getSession), updated, or revoked (wallet_revokeSession)
```

Key features:
- Wallet can approve a **subset** of requested scopes
- Wallet can add **additional** scopes beyond what was requested
- `sessionId` enables persistent sessions
- `wallet_sessionChanged` notification for wallet-initiated updates

#### CAIP-27: Wallet Invoke Method (Status: **Draft**)

Universal method invocation targeting a specific chain within a session:

```typescript
{
  method: "wallet_invokeMethod",
  params: {
    sessionId: "optional-session-id",    // from CAIP-25
    chainId: "eip155:1",                 // CAIP-2 target
    request: {
      method: "eth_sendTransaction",     // chain-specific method
      params: [{ from: "0x...", to: "0x...", value: "0x..." }]
    }
  }
}
```

Validation chain:
1. Check `chainId` against active session scopes
2. Check `request.method` is authorized for that chain
3. Optionally validate params
4. Route or reject — MUST NOT route invalid requests

#### Additional Relevant CAIPs

- **CAIP-211**: JSON-RPC Authority Negotiation — wallets and dApps negotiate RPC capability documents and preferred endpoints within a CAIP-25 session
- **CAIP-345**: Wallet Service — wallets expose an HTTP JSON-RPC endpoint for non-interactive methods (read-only queries can skip the interactive wallet UI)
- **CAIP-104**: Namespace-wide scope identifiers
- **CAIP-316**: Session lifecycle management (with/without sessionId)
- **CAIP-171**: Session ID format specification

### Maturity

- **CAIP-2 and CAIP-10**: ✅ **Final** — universally adopted
- **CAIP-25**: ⚠️ **Review** — actively used by WalletConnect and MetaMask Multichain API
- **CAIP-27**: ⚠️ **Draft** — implemented in WalletConnect and MetaMask but still evolving
- **CAIP-211, CAIP-345**: 🔬 **Early** — newer proposals, not widely adopted yet

### How NotSoSimple Could Use It

CAIP is **THE foundational layer** for NotSoSimple:
- **CAIP-2 as the universal chain identifier** in all internal APIs, plugin manifests, RPC routing, and storage
- **CAIP-10 as the universal account identifier** — every account the wallet manages is a CAIP-10 string
- **CAIP-25 as the dApp authorization protocol** — when dApps connect, they negotiate scopes per chain
- **CAIP-27 as the internal routing protocol** — the wallet shell routes `wallet_invokeMethod` calls to the appropriate chain plugin based on `chainId`
- **Plugin manifests use CAIP-2** to declare which chains they support

```typescript
// NotSoSimple chain plugin manifest
{
  "id": "chain-solana",
  "chains": ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"],
  "methods": ["signTransaction", "signMessage", "getBalance"],
  "keyDerivation": { "curve": "ed25519", "coinType": 501 }
}
```

---

## 3. WalletConnect v2 Multi-Chain

### What It Is

WalletConnect v2 is a protocol for connecting dApps to wallets via an end-to-end encrypted relay. Its **Universal Provider** abstracts chain differences behind a CAIP-based namespace system.

### How It Works

**Session establishment:**
```typescript
import UniversalProvider from "@walletconnect/universal-provider";

const provider = await UniversalProvider.init({
  projectId: "YOUR_PROJECT_ID",
  metadata: { name: "MyDApp", description: "...", url: "...", icons: ["..."] }
});

// Connect — propose multi-chain namespaces
await provider.connect({
  requiredNamespaces: {
    eip155: {
      methods: ["eth_sendTransaction", "personal_sign"],
      chains: ["eip155:1", "eip155:137"],
      events: ["chainChanged", "accountsChanged"]
    }
  },
  optionalNamespaces: {
    solana: {
      methods: ["signTransaction", "signMessage"],
      chains: ["solana:5eykt4..."],
      events: []
    }
  }
});
```

**Chain-targeted requests:**
```typescript
// Request targets a specific CAIP-2 chain
const result = await provider.request(
  { method: "eth_getBalance", params: ["0x...", "latest"] },
  "eip155:1"  // chain target
);

// Switch default chain
provider.setDefaultChain("eip155:56");
```

**Internal architecture:**
- Universal Provider creates **namespace-specific sub-providers** based on approved session:
  - `eip155` → `Eip155Provider`
  - Everything else → `GenericProvider`
- Requests are routed by parsing the `namespace:chainId` from the chain argument
- Sub-providers are created dynamically from approved session namespaces

**Session negotiation:**
1. dApp sends `requiredNamespaces` + `optionalNamespaces`
2. Wallet validates and approves (must satisfy all required, may partially satisfy optional)
3. Session includes approved `accounts`, `methods`, `events` per namespace
4. Session is encrypted and relayed through WalletConnect relay server

### Maturity

✅ **Production-ready**. WalletConnect v2 is the industry standard for wallet-dApp connectivity. Rebranded to Reown in 2024-2025. Supports EVM, Solana, Cosmos, Polkadot, and any chain via generic namespace handlers.

### How NotSoSimple Could Use It

- **Implement WalletConnect v2 in the wallet shell** (not in chain plugins) — the shell handles session negotiation, the chain plugins handle the actual signing
- **Use WalletConnect's namespace model as a reference** for NotSoSimple's internal plugin routing
- **Universal Provider pattern** is a great reference for how to dynamically create chain-specific handlers from session data
- The required/optional namespace negotiation pattern maps well to plugin capability discovery

---

## 4. Keyring API / Account Snaps

### What It Is

MetaMask's Keyring API (`@metamask/keyring-api`) lets Snaps add **custom account types** to MetaMask. This separates the wallet's key management from account management — a Snap can implement completely custom key generation, derivation, and signing while MetaMask handles the UI.

### How It Works

**Snap implements the `Keyring` interface:**
```typescript
class MySnapKeyring implements Keyring {
  async listAccounts(): Promise<KeyringAccount[]> { }
  async getAccount(id: string): Promise<KeyringAccount> { }
  async createAccount(options?: Record<string, Json>): Promise<KeyringAccount> { }
  async filterAccountChains(id: string, chains: string[]): Promise<string[]> { }
  async updateAccount(account: KeyringAccount): Promise<void> { }
  async deleteAccount(id: string): Promise<void> { }
  async submitRequest(request: KeyringRequest): Promise<SubmitRequestResponse> { }
  // ... additional methods
}
```

**Account types supported (as of July 2026):**
| Type | Description |
|------|-------------|
| `eip155:eoa` | Standard Ethereum EOA |
| `eip155:erc4337` | Smart contract account (ERC-4337) |
| `bip122:p2wpkh` | Bitcoin SegWit |
| `stellar:account` | Stellar (added 2026) |
| `any:account` | Generic type for development/new chain integration |

**Request handling:**
```typescript
// MetaMask routes requests to the Snap via submitRequest
{
  id: "d6e23af6-...",
  scope: "",                    // CAIP-2 chain ID (currently empty, use request's chain)
  account: "69438371-...",      // Account UUID
  request: {
    method: "personal_sign",
    params: ["0x4578...", "0x5874..."]
  }
}

// Snap responds synchronously or asynchronously
return { pending: false, result: signedData };
// OR
return { pending: true, redirect: { message: "Approve on hardware wallet", url: "..." } };
```

**Manifest permissions:**
```json
{
  "initialPermissions": {
    "endowment:keyring": {
      "allowedOrigins": ["https://my-companion-dapp.com"]
    },
    "endowment:rpc": { "dapps": true },
    "snap_manageAccounts": {},
    "snap_manageState": {}
  }
}
```

**Events system:**
- `KeyringEvent.AccountCreated` — Snap notifies MetaMask when account is created
- `KeyringEvent.AccountUpdated` — Account metadata changed
- `KeyringEvent.AccountDeleted` — Account removed

### Maturity

✅ **Production-ready** (since MetaMask 11.4). Actively evolving — `any:account` type added July 2025 for development purposes. The API is stable but the range of supported account types is growing.

### How NotSoSimple Could Use It

This is the **key pattern for NotSoSimple's account management**:
- **Keyring interface as the plugin contract** — each chain plugin implements `createAccount`, `listAccounts`, `submitRequest`, `deleteAccount`
- **Account type registry** — plugins register what account types they support (using CAIP-2 namespaces)
- **Request routing by account** — wallet shell looks up which plugin owns an account, routes signing requests to it
- **Event-driven updates** — plugins emit events when accounts change, wallet shell updates UI
- **Async signing support** — critical for hardware wallets, MPC, and remote signing services

```typescript
// NotSoSimple chain plugin interface (inspired by Keyring API)
interface ChainPlugin {
  readonly chainIds: string[];  // CAIP-2 chains supported
  
  createAccount(options: CreateAccountOptions): Promise<Account>;
  listAccounts(): Promise<Account[]>;
  submitRequest(request: SignRequest): Promise<SignResponse>;
  
  // Chain-specific capabilities
  getBalance(accountId: string): Promise<string>;
  buildTransaction(params: TxParams): Promise<UnsignedTx>;
  broadcastTransaction(signedTx: Uint8Array): Promise<string>;
}
```

---

## 5. Dynamic Module Loading

### What It Is

Runtime loading of chain provider code — the wallet doesn't bundle all chain logic at build time. Instead, chain modules are loaded on demand when the user activates a chain or installs a plugin.

### Approaches & Security Implications

#### 1. Dynamic `import()` (ES Modules)
```typescript
// Load a chain module at runtime
const solanaPlugin = await import('./plugins/solana/index.js');
const provider = new solanaPlugin.SolanaChainProvider(config);
```
- ✅ Native browser/Node.js support, tree-shakeable
- ✅ Code-split at build time, loaded on demand
- ⚠️ In Chrome extensions (MV3): **all code must be bundled in the extension package** — no remote dynamic imports
- ⚠️ `eval()` and `new Function()` are blocked in MV3 extension pages

#### 2. Web Workers / Offscreen Documents
```typescript
// Run chain logic in an isolated worker
const worker = new Worker('./plugins/solana/worker.js');
worker.postMessage({ method: 'signTransaction', params: {...} });
worker.onmessage = (e) => { /* handle result */ };
```
- ✅ True isolation — plugin code runs in a separate thread with no DOM access
- ✅ Crash isolation — a buggy plugin doesn't crash the wallet
- ⚠️ Communication overhead (structured clone / transferables)
- ⚠️ No shared memory by default (good for security)

#### 3. Sandboxed Iframes (Chrome Extensions)
```html
<!-- manifest.json -->
{ "sandbox": { "pages": ["sandbox.html"] } }
```
```javascript
// sandbox.html can use eval(), new Function(), load dynamic code
// But CANNOT access extension APIs or host page DOM
// Communication only via window.postMessage
```
- ✅ Can run untrusted/dynamic code (eval allowed in sandbox)
- ✅ No access to extension APIs — isolated by design
- ✅ This is exactly how MetaMask Snaps work (SES + sandbox)
- ⚠️ No direct API access — all capability via message passing

#### 4. WebAssembly Modules
```javascript
// Load chain-specific crypto in WASM
const wasmReady = WebAssembly.instantiateStreaming(
  fetch(new URL("./ed25519.wasm", import.meta.url))
);
```
- ✅ Near-native performance for cryptographic operations
- ✅ Memory-sandboxed (linear memory model)
- ✅ Allowed in MV3 with `'wasm-unsafe-eval'` CSP directive
- ⚠️ `.wasm` files must be packaged in the extension (no remote loading)
- ⚠️ Limited to computation — no I/O, no DOM, no network

### Security Summary

| Approach | Isolation | Can Load Remote Code? | Performance | Extension Compatible? |
|----------|-----------|----------------------|-------------|----------------------|
| Dynamic import | Same process | ❌ MV3 forbids remote | Excellent | ✅ If bundled |
| Web Workers | Thread-level | ❌ MV3 forbids remote | Good (message overhead) | ✅ Via offscreen doc |
| Sandboxed iframe | Process-level | ✅ (sandbox only) | Good (message overhead) | ✅ Sandbox pages |
| WebAssembly | Memory-level | ❌ Must be packaged | Excellent (crypto) | ✅ With wasm-unsafe-eval |
| SES (MetaMask) | Language-level | ❌ Audited bundles | Good | ✅ |

### How NotSoSimple Could Use It

**Recommended architecture — layered isolation:**
1. **Chain plugins as bundled ES modules** — loaded via dynamic `import()` from the extension package
2. **Cryptographic operations in WASM** — Ed25519, secp256k1, etc. in WebAssembly for performance
3. **Plugin execution in Web Workers** — each chain plugin runs in its own worker, communicating via JSON-RPC messages
4. **Capability-based permissions** — plugins declare what they need (network access, key derivation, storage), wallet shell grants via message-passing bridges
5. **For a web app version** — sandboxed iframes provide the strongest isolation for untrusted plugin code

---

## 6. JSON-RPC as Universal Transport

### What It Is

JSON-RPC 2.0 is a stateless, transport-agnostic remote procedure call protocol. Most major blockchains either natively use JSON-RPC (Ethereum, Polygon, etc.) or have JSON-RPC-compatible interfaces.

### Chain RPC Landscape

| Chain Family | Native RPC Protocol | JSON-RPC Compatible? |
|-------------|---------------------|---------------------|
| Ethereum/EVM | JSON-RPC | ✅ Native |
| Solana | JSON-RPC | ✅ Native |
| Bitcoin | JSON-RPC | ✅ Native |
| Cosmos | gRPC + REST (LCD) | ⚠️ Needs adapter |
| Polkadot | JSON-RPC (Substrate) | ✅ Native |
| NEAR | JSON-RPC | ✅ Native |
| Sui | JSON-RPC | ✅ Native |
| Aptos | REST API | ⚠️ Needs adapter |
| TON | REST + ADNL | ⚠️ Needs adapter |
| TRON | JSON-RPC + HTTP | ✅ Partial |

### Standards Stack

1. **EIP-1193**: Ethereum Provider API — `provider.request({ method, params })` — transport-agnostic wrapper
2. **EIP-2696**: JavaScript `request` method RPC transport — formalizes the request interface
3. **CAIP-25**: Session handshake negotiating which JSON-RPC methods are authorized per chain
4. **CAIP-27**: Wraps any chain's JSON-RPC call in a universal envelope with CAIP-2 targeting
5. **CAIP-211**: Authority negotiation — wallets and dApps exchange RPC capability documents
6. **CAIP-345**: Wallet service — wallets expose HTTP JSON-RPC endpoints for non-interactive methods

### The Universal Envelope Pattern

```typescript
// CAIP-27 wraps ANY chain's RPC call
{
  method: "wallet_invokeMethod",
  params: {
    chainId: "solana:5eykt4...",        // CAIP-2 target
    request: {
      method: "signTransaction",         // chain-native method
      params: { /* chain-native params */ }
    }
  }
}
```

This creates a **two-layer JSON-RPC architecture**:
- **Outer layer**: Wallet-level methods (`wallet_createSession`, `wallet_invokeMethod`, etc.)
- **Inner layer**: Chain-specific methods (`eth_sendTransaction`, `signTransaction`, etc.)

### Maturity

✅ **Production-ready**. JSON-RPC is the de facto standard for blockchain communication. The CAIP envelope pattern is used by WalletConnect v2 and MetaMask Multichain API.

### How NotSoSimple Could Use It

**JSON-RPC is the universal glue:**
- **External interface**: dApps communicate with the wallet via JSON-RPC (CAIP-25/27)
- **Internal interface**: Wallet shell communicates with chain plugins via JSON-RPC messages
- **Plugin-to-node**: Chain plugins communicate with blockchain nodes via JSON-RPC
- **For non-JSON-RPC chains**: Plugins internally translate to gRPC/REST but expose a JSON-RPC interface to the wallet shell

```
[dApp] --CAIP-27--> [Wallet Shell] --JSON-RPC--> [Chain Plugin Worker] --native RPC--> [Blockchain Node]
```

---

## 7. EIP-6963: Multi-Injected Provider Discovery

### What It Is

EIP-6963 solves the "last wallet wins" problem where multiple browser extension wallets fight over `window.ethereum`. It introduces an **event-based discovery protocol** so dApps can discover and present all installed wallets.

### How It Works

**Wallet announces itself:**
```typescript
// Wallet extension dispatches this on page load
window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
  detail: Object.freeze({
    info: {
      uuid: "350670db-19fa-4704-a166-e52e178571c8",   // UUIDv4, unique per session
      name: "NotSoSimple Wallet",
      icon: "data:image/svg+xml;base64,...",
      rdns: "com.notsosimple.wallet"                   // Reverse DNS identifier
    },
    provider: myEIP1193Provider   // The actual EIP-1193 provider object
  })
}));
```

**dApp discovers wallets:**
```typescript
const wallets: Map<string, EIP6963ProviderDetail> = new Map();

window.addEventListener('eip6963:announceProvider', (event) => {
  wallets.set(event.detail.info.uuid, event.detail);
  renderWalletList(wallets);  // Show all discovered wallets to user
});

// Trigger discovery
window.dispatchEvent(new Event('eip6963:requestProvider'));
```

**Key properties:**
- `uuid`: UUIDv4, unique per browser session
- `name`: Human-readable wallet name
- `icon`: 96x96px minimum, displayed in wallet selection UI
- `rdns`: Reverse DNS for stable identification (e.g., `io.metamask`, `com.notsosimple.wallet`)

### Maturity

✅ **Production-ready and widely adopted**. MetaMask, all major wallets, wagmi v2, ConnectKit, RainbowKit, and AppKit all support EIP-6963. It is the **preferred** wallet discovery mechanism, with `window.ethereum` as fallback for older wallets.

### How NotSoSimple Could Use It

- **Implement EIP-6963 provider announcement** in the browser extension to participate in multi-wallet discovery
- **Announce per-chain providers** or a single universal provider with `rdns: "com.notsosimple.wallet"`
- **Keep `window.ethereum` fallback** for compatibility with older dApps
- **For multi-chain**: The announced provider can internally route based on the chain context of the connected dApp

---

## 8. Cosmos IBC / Cross-Chain Messaging

### What It Is

The Inter-Blockchain Communication (IBC) protocol is an open standard for secure, trust-minimized interoperability. It connects 115+ public blockchain networks. IBC v2 introduces **General Message Passing (GMP)** for arbitrary cross-chain contract execution.

### How It Works

**Three layers:**
1. **Verification Layer**: Light clients verify messages across chains (consensus, attestation, or ZK-proof clients)
2. **IBC Core Layer**: Router authenticates and dispatches packets to applications
3. **Application Layer**: Business logic (token transfers, GMP, interchain accounts)

**General Message Passing (ICS-27-GMP):**
```typescript
// Cosmos side: send a cross-chain call
MsgSendCall {
  source_client: "07-tendermint-0",
  sender: "cosmos1...",
  receiver: "0xContractAddress",
  salt: "unique-salt",
  payload: encodedCalldata,
  timeout_timestamp: 1700000000,
  encoding: "abi"
}

// EVM side
ICS27GMP.sendCall({
  sourceClient: "07-tendermint-0",
  receiver: "cosmos1...",
  salt: bytes32,
  payload: abi.encode(...),
  timeoutTimestamp: 1700000000,
  memo: ""
});
```

**Flow:**
1. Sender calls `sendCall` with receiver, payload, and salt
2. GMP constructs a packet and submits via IBC router
3. Relayer picks up commitment proof and submits to destination
4. Destination derives a deterministic GMP account for `(clientId, sender, salt)`
5. GMP account executes payload on receiver contract
6. Acknowledgement returned to sender

**Key design patterns:**
- **Deterministic accounts** — same (clientId, sender, salt) always produces the same account address
- **Relayers are permissionless and trustless** — verification via light clients
- **Transport agnostic** — IBC core makes no assumptions about consensus or state machine
- **Multi-ecosystem** — implementations exist for Cosmos, EVM (Solidity), and Solana

### Maturity

✅ **Production-ready for Cosmos ecosystem**. IBC v2 with GMP is newer but actively deployed. EVM implementations (solidity-ibc-eureka) are in production. Cross-ecosystem bridges (Cosmos↔EVM↔Solana) are live.

### How NotSoSimple Could Use It

IBC patterns are **less directly applicable** to wallet plugin architecture but offer useful concepts:
- **Light client verification** as a model for plugin trust — the wallet can verify chain state without trusting the plugin entirely
- **Deterministic account derivation** — given the same inputs, always derive the same address (useful for cross-chain identity)
- **Layered architecture** (verification → core → application) maps to (sandbox → router → plugin)
- **For cross-chain features**: If NotSoSimple supports cross-chain swaps/bridges, IBC is the standard for Cosmos-based routing

---

## 9. Chain-Agnostic Wallet Frameworks

### A. Open Wallet Standard (OWS)

**URL**: [openwallet.sh](https://openwallet.sh/) | [GitHub](https://github.com/open-wallet-standard/core/)

**What it is**: An MIT-licensed open standard for local wallet storage, delegated agent access, and policy-gated signing across every chain. Created February 2026.

**Key features:**
- **CAIP-2/CAIP-10 everywhere** — all APIs use chain-agnostic identifiers
- **One signing interface for all chains**: `sign({ walletId, chainId, transactionHex })`
- **Policy engine** — pre-signing checks (chain allowlists, expiry, rate limits, custom executables)
- **Agent-first design** — API keys with scoped permissions for AI agents and automation
- **Supported chains**: EVM, Solana, Bitcoin, Cosmos, Tron, TON, Sui, XRPL, Spark, Filecoin, NEAR, Cardano, Midnight

**Signing interface:**
```typescript
interface SignRequest {
  walletId: WalletId;      // UUID
  chainId: ChainId;        // CAIP-2
  transactionHex: string;  // hex-encoded serialized tx bytes
}

// Flow: resolve wallet → resolve chain plugin → authenticate →
//       evaluate policies → decrypt key → sign → wipe key → return
```

**Architecture:**
- Chain-specific logic handled by **chain plugins** (signer implementations)
- Key material encrypted at rest, decrypted only inside signing path
- In-process hardening, key material wiped after use

**Maturity**: ⚠️ v1.4.3 (November 2026) — relatively new but actively developed, well-documented, MIT-licensed.

### B. Tether WDK (Wallet Development Kit)

**URL**: [wdk.tether.io](https://wdk.tether.io/) | [docs](https://docs.wdk.tether.io/)

**What it is**: Tether's open-source, modular SDK for building self-custodial multi-chain wallets. Cross-platform (Node.js, React Native, Bare runtime).

**Key features:**
- **Registration-based module system** — register chain wallet modules and protocol modules on a central orchestrator
- **Self-custodial** — private keys never leave the user's device
- **Cross-platform** — same code runs on Node.js, React Native, embedded Bare runtime
- **100% open source, zero vendor lock-in**
- **Supported chains**: Bitcoin, Ethereum/EVM, Solana, TON, TRON, Aptos, Spark, more via modules

**Module architecture:**
```typescript
const wdk = new WDK(seedPhrase)
  .registerWallet('ethereum', WalletManagerEvm, { provider: 'https://eth.drpc.org' })
  .registerWallet('bitcoin', WalletManagerBtc, { provider: 'https://btc-rpc.example.com' })
  .registerWallet('solana', WalletManagerSol, { provider: 'https://sol.drpc.org' })
  .registerProtocol('ethereum', 'swap', MySwapProtocol, config)
  .registerProtocol('*', 'bridge', MyBridgeProtocol, config);
```

**Module types:**
| Type | Purpose |
|------|---------|
| Wallet | Blockchain-specific operations (send, receive, sign) |
| Swidge | Combined swap+bridge routing |
| Swap | DEX token swapping |
| Bridge | Cross-chain asset transfers |
| Lending | DeFi lending/borrowing |
| Smart Deposit | Provider-managed deposit addresses |

**Maturity**: ⚠️ **Beta** (1.0.0-beta.31 as of Nov 2026) — backed by Tether, actively developed, production-used in 100K+ wallets.

### C. Wallet01 (Huddle01)

**URL**: [GitHub](https://github.com/Huddle01/Wallet01)

**What it is**: An open-source, chain-agnostic wallet framework with plug-and-play architecture.

**Key features:**
- **Chain-agnostic core** — `@wallet01/core` provides the base structure
- **Ecosystem connectors** — `@wallet01/evm`, `@wallet01/solana`, `@wallet01/cosmos`
- Statically typed, modular

**Maturity**: ⚠️ **Beta** — smaller community, fewer chains than OWS or WDK.

### D. Turnkey

**URL**: [turnkey.com](https://docs.turnkey.com/)

**What it is**: Hosted wallet infrastructure operating at the **cryptographic curve level** rather than the chain level.

**Key design:**
- **Curve-level operations**: Secp256k1 (Bitcoin, Ethereum, Cosmos), Ed25519 (Solana, Polkadot, Stellar, Sui)
- With ~10 curves, supports virtually all cryptocurrencies
- Tiered support: Curve → Address derivation → SDK for tx construction → Transaction parsing + policies

**Maturity**: ✅ **Production-ready** — but it's hosted infrastructure (not an open-source wallet framework). Useful as a backend service, not as the basis for a self-custodial wallet.

### E. Levain

**URL**: [levain.tech](https://levain.tech/)

**What it is**: Enterprise wallet-as-a-service with multi-chain support. Custodial/MPC-based.

**Maturity**: ✅ **Production** — but custodial, closed-source, enterprise-focused. Not suitable as a basis for NotSoSimple's self-custodial design.

### Framework Comparison

| Framework | Open Source | Self-Custodial | Plugin Architecture | CAIP Support | Maturity |
|-----------|-----------|---------------|-------------------|-------------|---------|
| **OWS** | ✅ MIT | ✅ Local keys | ✅ Chain plugins | ✅ Full CAIP-2/10 | v1.4.3 |
| **Tether WDK** | ✅ | ✅ | ✅ Module registration | ⚠️ Implicit | Beta |
| **Wallet01** | ✅ | ✅ | ✅ Connectors | ⚠️ Limited | Beta |
| **Turnkey** | ❌ Hosted | ⚠️ Hosted | ❌ Monolithic | ❌ | Production |
| **Levain** | ❌ Closed | ❌ Custodial | ❌ | ❌ | Production |

---

## 10. Blockchain RPC Gateway Patterns

### What They Are

RPC gateway services provide unified API access across multiple blockchains, abstracting away the complexity of running and maintaining blockchain nodes.

### Major Providers

#### Ankr — Advanced API
- **Single entry point**: `https://rpc.ankr.com/multichain/` — one endpoint for cross-chain queries
- **Geo-distributed** load balancers (no single centralized gateway)
- **Cross-chain methods**: `ankr_getBlocks`, `ankr_getTokenBalances`, etc. query across 19+ chains simultaneously
- **Agentic RPC**: MCP server for AI agents + TORPC (ABI-decoded, token-efficient responses)

#### BlockPI Network
- **70+ blockchain networks** supported
- **Architecture**: Users → Gateway → Load Balancer → Node Client
- Load balancer algorithm is chain-specific, iteratively optimized
- General gateways (all chains) + private gateways (customized services)

#### dRPC
- **200+ blockchain networks**, 40+ underlying providers
- **Architecture**: Dproxy (gateway proxy) → Dshackle (open-source routing library) → Data providers
- Provider selection based on: location, capacity, performance, capabilities, state
- Per-provider rating recalculated every second
- **Products**: NodeCloud (endpoint management), Data & Wallet API (indexed queries)

#### Others
- **Alchemy** — EVM + Solana, indexed APIs
- **Infura** (ConsenSys) — EVM, IPFS
- **QuickNode** — 25+ chains, marketplace for add-ons
- **Chainstack** — Dedicated + elastic nodes

### Universal RPC Patterns

```
[Wallet Plugin] → [RPC Gateway] → [Load Balancer] → [Node Provider] → [Blockchain]
```

**Benefits:**
- No need to run nodes — dramatically reduces infrastructure
- Automatic failover and load balancing
- Geo-distributed for low latency
- Some offer cross-chain aggregation (single call, multiple chains)

**Per-chain endpoint pattern:**
```
https://rpc.ankr.com/{chain}/{api-key}
https://lb.drpc.live/{network}/{api-key}
https://{chain}.blockpi.network/v1/rpc/{api-key}
```

### Maturity

✅ **Production-ready**. These services power the majority of dApp backends. Ankr, dRPC, and others support 70-200+ chains with high availability.

### How NotSoSimple Could Use It

**RPC gateways are the default node infrastructure:**
- **Chain plugins should accept configurable RPC endpoints** — users can choose their provider
- **Default to public RPC gateways** (Ankr, dRPC, BlockPI) for zero-configuration setup
- **Multi-provider fallback** — if one gateway is down, automatically try another
- **Consider Ankr's Agentic RPC** for AI-agent features (MCP server, TORPC)
- **Cross-chain queries via Advanced APIs** — balance aggregation, token discovery across chains
- **Plugin manifest includes default RPC endpoints:**

```typescript
{
  "id": "chain-ethereum",
  "chains": ["eip155:1"],
  "defaultRpc": [
    "https://rpc.ankr.com/eth",
    "https://lb.drpc.live/ethereum",
    "https://ethereum.blockpi.network/v1/rpc/public"
  ]
}
```

---

## 11. Synthesis: Architecture for NotSoSimple

### Core Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     NotSoSimple Wallet                       │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐  │
│  │                    Wallet Shell                        │  │
│  │                                                        │  │
│  │  ┌──────────┐  ┌──────────┐  ┌───────────────────┐    │  │
│  │  │    UI    │  │  Vault   │  │   Plugin Manager  │    │  │
│  │  │ (React)  │  │ (Encrypt)│  │  (Load/Route/     │    │  │
│  │  │          │  │          │  │   Sandbox)        │    │  │
│  │  └──────────┘  └──────────┘  └─────────┬─────────┘    │  │
│  │                                        │               │  │
│  │  ┌──────────┐  ┌──────────┐  ┌────────┴──────────┐    │  │
│  │  │  CAIP-25 │  │ EIP-6963 │  │   JSON-RPC Router │    │  │
│  │  │ Sessions │  │ Announce │  │  (CAIP-27 based)   │    │  │
│  │  └──────────┘  └──────────┘  └────────┬──────────┘    │  │
│  │                                        │               │  │
│  └────────────────────────────────────────┼───────────────┘  │
│                                           │                  │
│  ┌────────────────────────────────────────┼───────────────┐  │
│  │              Plugin Sandbox Layer       │               │  │
│  │  ┌──────────┐ ┌──────────┐ ┌──────────┐               │  │
│  │  │  Worker  │ │  Worker  │ │  Worker  │  ...           │  │
│  │  │  EVM     │ │  Solana  │ │  Bitcoin │               │  │
│  │  │  Plugin  │ │  Plugin  │ │  Plugin  │               │  │
│  │  └────┬─────┘ └────┬─────┘ └────┬─────┘               │  │
│  └───────┼─────────────┼────────────┼─────────────────────┘  │
│          │             │            │                         │
└──────────┼─────────────┼────────────┼─────────────────────────┘
           │             │            │
    ┌──────▼──────┐ ┌────▼─────┐ ┌───▼──────┐
    │ RPC Gateway │ │ RPC Node │ │ RPC Node │
    │ (Ankr/dRPC) │ │ (Solana) │ │ (Bitcoin)│
    └─────────────┘ └──────────┘ └──────────┘
```

### Key Design Decisions

| Decision | Pattern | Source |
|----------|---------|--------|
| Chain identification | CAIP-2 everywhere | CAIP Standards |
| Account identification | CAIP-10 everywhere | CAIP Standards |
| dApp authorization | CAIP-25 session negotiation | CAIP + WalletConnect |
| Request routing | CAIP-27 envelope → chain plugin | CAIP + MetaMask Multichain |
| Plugin isolation | Web Workers + permissions | MetaMask Snaps |
| Plugin interface | Keyring API pattern (JSON-RPC) | MetaMask Account Snaps |
| Key derivation | BIP-44 entropy API (plugin never sees seed) | MetaMask Snaps |
| dApp discovery | EIP-6963 provider announcement | EIP-6963 |
| Node access | Configurable RPC gateways | Ankr/dRPC/BlockPI |
| Cross-chain comms | WalletConnect v2 (external) | WalletConnect |

### Plugin Manifest Specification

```typescript
interface ChainPluginManifest {
  // Identity
  id: string;                          // "chain-solana"
  name: string;                        // "Solana Chain Support"
  version: string;                     // "1.0.0"
  
  // Chain support (CAIP-2)
  chains: string[];                    // ["solana:5eykt4...", "solana:EtWTRA..."]
  namespace: string;                   // "solana"
  
  // Cryptographic requirements
  keyDerivation: {
    curve: "secp256k1" | "ed25519" | "ed25519-bip32" | "p256";
    coinType: number;                  // BIP-44 coin type (501 for Solana)
    derivationPath: string;            // "m/44'/501'/{index}'/0'"
  };
  
  // Capabilities
  methods: string[];                   // ["signTransaction", "signMessage", "getBalance"]
  notifications: string[];             // ["accountsChanged"]
  
  // Permissions requested
  permissions: {
    network: boolean;                  // Can make network requests
    storage: boolean;                  // Can persist data
    notifications: boolean;            // Can show notifications
  };
  
  // Default RPC endpoints
  defaultRpcEndpoints: string[];       // ["https://rpc.ankr.com/solana", ...]
  
  // Entry point
  main: string;                        // "./dist/index.js" (bundled)
}
```

### Message Protocol (Shell ↔ Plugin)

```typescript
// Shell → Plugin: derive account
{ method: "deriveAccount", params: { entropy: Uint8Array, index: 0 } }

// Shell → Plugin: sign transaction
{ method: "signTransaction", params: { accountId: "solana:5eykt4...:7S3P4H...", transactionHex: "..." } }

// Shell → Plugin: get balance
{ method: "getBalance", params: { accountId: "solana:5eykt4...:7S3P4H..." } }

// Shell → Plugin: build transaction
{ method: "buildTransaction", params: { from: "...", to: "...", amount: "...", chainId: "solana:5eykt4..." } }

// Plugin → Shell: broadcast transaction (plugin requests network access)
{ method: "broadcastTransaction", params: { signedTx: "...", rpcEndpoint: "..." } }
```

### Implementation Priority

1. **Phase 1 — Core Shell**: UI, vault, encrypted key storage, CAIP-2/10 types, plugin loader, JSON-RPC router
2. **Phase 2 — First Plugin (EVM)**: Ethereum/EVM chain plugin as reference implementation
3. **Phase 3 — Plugin SDK**: Developer SDK for building chain plugins, documentation, testing harness
4. **Phase 4 — Multi-Chain**: Solana, Bitcoin plugins; WalletConnect v2 integration; EIP-6963
5. **Phase 5 — Ecosystem**: Plugin marketplace/registry, community plugins, CAIP-25 session management

### Key Open Questions

1. **Plugin distribution**: Extension update vs. separate plugin registry vs. bundled at build time?
2. **Plugin trust model**: Audit requirement (like MetaMask Snaps) vs. user-approved vs. curated registry?
3. **State management**: How much state can plugins persist? Encrypted by wallet shell or plugin-managed?
4. **Cross-plugin communication**: Can an EVM plugin talk to a Solana plugin (for bridging)?
5. **Hardware wallet support**: Does the hardware wallet adapter live in the shell or in chain plugins?

---

## References

- [MetaMask Snaps Documentation](https://docs.metamask.io/snaps/)
- [MetaMask Multichain API PR](https://github.com/MetaMask/snaps/pull/3759)
- [CAIP Standards](https://standards.chainagnostic.org/)
- [WalletConnect v2 Specs](https://specs.walletconnect.com/2.0/)
- [WalletConnect Universal Provider](https://docs.reown.com/advanced/providers/universal)
- [MetaMask Keyring API](https://github.com/MetaMask/keyring-api)
- [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963)
- [EIP-1193](https://eips.ethereum.org/EIPS/eip-1193)
- [Open Wallet Standard](https://openwallet.sh/)
- [Tether WDK](https://wdk.tether.io/)
- [Cosmos IBC](https://github.com/cosmos/ibc)
- [Turnkey Whitepaper](https://whitepaper.turnkey.com/)
- [Ankr Advanced API](https://www.ankr.com/docs/rpc-service/overview/)
- [dRPC](https://drpc.org/docs/howitworks/overview)
- [Chrome Extension MV3 Security](https://developer.chrome.com/docs/extensions/develop/migrate/improve-security)
