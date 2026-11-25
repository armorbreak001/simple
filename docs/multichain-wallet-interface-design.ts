/**
 * Multi-Chain Wallet — Chain Provider Interface Design
 * =====================================================
 *
 * Research-informed TypeScript interface design for abstracting blockchain
 * differences behind a common wallet provider interface.
 *
 * Sources studied:
 *   - MetaMask/core: multichain-account-service, multichain-transactions-controller,
 *     multichain-network-controller (messenger pattern, Bip44AccountProvider, group model)
 *   - Trust Wallet Core: TWCoinType → TWBlockchain → CoinEntry dispatcher,
 *     registry.json config, AnySigner unified signing
 *   - Chainberry Wallet: IWalletChainProvider + WalletProviderRegistry
 *   - COW wallet: ChainAdapter + ChainAdapterRegistry (Effect TS)
 *   - Dynamic SDK: WalletProvider per chain + WalletProviderRegistry with priority
 *   - XRPL Wallet Kit: capabilities-based adapter pattern
 */

// ─────────────────────────────────────────────────────────────────────────────
// 1. FOUNDATIONAL TYPES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Chain identifier. Follows a family-namespaced pattern:
 *   - "evm:1", "evm:137", "evm:42161"  (EVM chains by chainId)
 *   - "solana:mainnet", "solana:devnet"
 *   - "bitcoin:mainnet", "bitcoin:testnet"
 *   - "xrpl:mainnet", "xrpl:testnet"
 *   - "cosmos:cosmoshub-4", "cosmos:osmosis-1"
 *   - "algorand:mainnet"
 *   - "starknet:mainnet"
 *
 * This two-part scheme (family:network) is inspired by Trust Wallet's
 * TWBlockchain → TWCoinType mapping and MetaMask's approach of proxying
 * EVM networks through NetworkController while MultichainNetworkController
 * tracks whether the active context is EVM or non-EVM.
 */
export type ChainId = `${ChainFamily}:${string}`;

export type ChainFamily =
  | 'evm'
  | 'bitcoin'
  | 'solana'
  | 'cosmos'
  | 'xrpl'
  | 'algorand'
  | 'starknet'
  | 'aptos'
  | 'sui'
  | 'tron'
  | (string & {}); // open for extension

/**
 * Extract the family from a ChainId at the type level.
 */
export type FamilyOf<C extends ChainId> = C extends `${infer F}:${string}` ? F : never;

/**
 * Asset identifier — chain-qualified so the same symbol on different chains
 * is unambiguous.
 */
export interface AssetId {
  readonly chain: ChainId;
  readonly type: 'native' | 'token';
  /** Contract/mint/type address. Undefined for native assets. */
  readonly address?: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface TokenBalance {
  readonly asset: AssetId;
  /** Raw amount in smallest unit (wei, lamports, drops, etc.) */
  readonly amount: bigint;
}

export interface BalanceResult {
  readonly native: TokenBalance;
  readonly tokens: readonly TokenBalance[];
}

export interface FeeEstimate {
  readonly chain: ChainId;
  /** Estimated fee in native asset smallest unit */
  readonly amount: bigint;
  /** Optional breakdown for chains with complex fee models */
  readonly breakdown?: Record<string, bigint>;
  /** Optional priority levels */
  readonly priority?: {
    readonly slow: bigint;
    readonly medium: bigint;
    readonly fast: bigint;
  };
}

export interface UnsignedTransaction {
  readonly chain: ChainId;
  readonly from: string;
  /**
   * Chain-native transaction payload. Opaque to the common layer;
   * each chain provider knows its own format.
   * Examples: EVM → { to, value, data, nonce, gasLimit }
   *           Solana → VersionedTransaction bytes
   *           XRPL → { TransactionType, Account, ... }
   */
  readonly payload: unknown;
  readonly estimatedFee?: bigint;
  readonly metadata?: Record<string, unknown>;
}

export interface SignedTransaction {
  readonly chain: ChainId;
  /** Serialized signed bytes, ready to broadcast */
  readonly raw: Uint8Array;
  /** Precomputed transaction hash/id */
  readonly hash: string;
  /** Reference back to the unsigned version */
  readonly unsigned: UnsignedTransaction;
}

export type TransactionStatus =
  | 'pending'
  | 'confirmed'
  | 'failed'
  | 'dropped'
  | 'unknown';

export interface TransactionReceipt {
  readonly chain: ChainId;
  readonly hash: string;
  readonly status: TransactionStatus;
  readonly blockNumber?: bigint;
  readonly blockHash?: string;
  readonly fee?: bigint;
  readonly timestamp?: number;
  /** Chain-native receipt for consumers that need full details */
  readonly raw?: unknown;
}

export interface TxHistoryItem {
  readonly chain: ChainId;
  readonly hash: string;
  readonly from: string;
  readonly to?: string;
  readonly asset: AssetId;
  readonly amount: bigint;
  readonly fee?: bigint;
  readonly status: TransactionStatus;
  readonly timestamp: number;
  readonly direction: 'incoming' | 'outgoing' | 'self';
  readonly raw?: unknown;
}

export interface TxHistoryQuery {
  readonly address: string;
  /** Optional cursor-based pagination */
  readonly cursor?: string;
  readonly limit?: number;
  /** Filter by asset */
  readonly asset?: AssetId;
}

export interface TxHistoryPage {
  readonly items: readonly TxHistoryItem[];
  readonly nextCursor?: string;
  readonly hasMore: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. CORE CHAIN PROVIDER INTERFACE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The 8 universal operations every chain must support.
 *
 * Design rationale:
 * - Mirrors the ChainAdapter pattern from the COW wallet (Effect TS architecture)
 * - Similar to Trust Wallet Core's CoinEntry which defines deriveAddress,
 *   sign, plan, preImageHashes per blockchain family
 * - Aligns with Chainberry's IWalletChainProvider (send, estimateFee, getBalances)
 * - Uses Promises rather than Effect for broader ecosystem compatibility
 *
 * Note on signing: signing takes Uint8Array privateKey rather than a key
 * reference. In production, a KeyringService sits above the provider and
 * manages key material — the provider is a pure signer.
 */
export interface ChainProvider {
  /** Which chain this provider handles */
  readonly chainId: ChainId;

  /** Human-readable chain name for UIs */
  readonly displayName: string;

  /**
   * Derive an address from a seed/mnemonic + derivation index.
   *
   * Equivalent to Trust Wallet's TWHDWallet → deriveAddress.
   * MetaMask delegates this to Bip44AccountProvider per chain.
   */
  deriveAddress(seed: Uint8Array, index: number): Promise<DerivedAddress>;

  /**
   * Fetch balances for an address — native asset plus all tokens.
   *
   * MetaMask's MultichainBalancesController listens for
   * AccountsController:accountBalancesUpdated events from chain snaps.
   */
  getBalance(address: string): Promise<BalanceResult>;

  /**
   * Estimate the fee for a transaction before building it.
   *
   * Accepts a partial tx description so the provider can simulate.
   */
  estimateFee(params: TransactionParams): Promise<FeeEstimate>;

  /**
   * Build an unsigned transaction from high-level parameters.
   *
   * The provider fills in chain-specific details (nonce, recent blockhash,
   * sequence number, gas limit, etc.)
   */
  buildTransaction(params: TransactionParams): Promise<UnsignedTransaction>;

  /**
   * Sign a transaction with a private key.
   *
   * Mirrors Trust Wallet's AnySigner.sign(input, coinType).
   * The provider handles chain-specific serialization.
   */
  signTransaction(
    unsignedTx: UnsignedTransaction,
    privateKey: Uint8Array
  ): Promise<SignedTransaction>;

  /**
   * Broadcast a signed transaction to the network.
   *
   * Returns the transaction hash on successful submission.
   * Note: successful broadcast ≠ confirmed — use getTransactionStatus to poll.
   */
  broadcastTransaction(signedTx: SignedTransaction): Promise<string>;

  /**
   * Get paginated transaction history for an address.
   *
   * MetaMask stores this as accountId → chainId → TransactionStateEntry[].
   */
  getTransactionHistory(query: TxHistoryQuery): Promise<TxHistoryPage>;

  /**
   * Check the current status of a transaction.
   */
  getTransactionStatus(txHash: string): Promise<TransactionReceipt>;
}

export interface DerivedAddress {
  readonly address: string;
  readonly publicKey: Uint8Array;
  /** BIP-44 derivation path used */
  readonly derivationPath: string;
}

/**
 * High-level transaction parameters — the common fields needed to describe
 * "send X from A to B". Chain providers translate this into chain-native format.
 */
export interface TransactionParams {
  readonly from: string;
  readonly to: string;
  readonly asset: AssetId;
  readonly amount: bigint;
  /** Optional memo/tag for chains that use them (XRPL destination tag, Cosmos memo) */
  readonly memo?: string;
  /**
   * Chain-specific overrides. Typed per-chain via the extension system (§5).
   * The common layer passes this through opaquely.
   */
  readonly chainSpecific?: Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. CHAIN CONFIGURATION (inspired by Trust Wallet's registry.json)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Static chain metadata. Modeled after Trust Wallet's registry.json entries
 * which define coinId, blockchain family, derivation paths, curve, address
 * prefixes, and chain-specific params (chainId for EVM, hrp for Cosmos).
 *
 * This separates "what the chain IS" from "how to interact with it" (the provider).
 */
export interface ChainConfig {
  readonly chainId: ChainId;
  readonly family: ChainFamily;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;

  /** SLIP-44 coin type for BIP-44 derivation */
  readonly slip44: number;
  /** Default derivation path template. Use {index} as placeholder. */
  readonly derivationPath: string;
  /** Elliptic curve used */
  readonly curve: 'secp256k1' | 'ed25519' | 'nist256p1' | 'stark';

  /** RPC endpoint(s) for this chain */
  readonly rpcUrls: readonly string[];
  /** Block explorer URL template. Use {tx} or {address} as placeholders. */
  readonly explorerUrl?: string;

  /**
   * Open extension point for chain-specific params.
   * EVM: { evmChainId: number }
   * Cosmos: { hrp: string, gasPrice: string }
   * XRPL: { reserveBase: number, reserveIncrement: number }
   * Bitcoin: { p2pkhPrefix: number, p2shPrefix: number, hrp: string }
   */
  readonly params: Record<string, unknown>;

  /** Whether this chain is a testnet */
  readonly testnet?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. PROVIDER REGISTRY & DISCOVERY
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Provider factory — creates a ChainProvider from a ChainConfig.
 *
 * This is the registration unit. Inspired by:
 * - Trust Wallet's coinDispatcher which maps TWBlockchain → CoinEntry
 * - Chainberry's WalletProviderRegistry which routes (token, network) → provider
 * - Dynamic SDK's WalletProviderRegistry with priority-based registration
 * - SAM Terminal's plugin lifecycle (Load → Register → Initialize → Destroy)
 *
 * One factory handles an entire chain family. For example, an EvmProviderFactory
 * handles all evm:* chains, just as Trust Wallet's Ethereum::Entry handles 40+
 * EVM chains differentiated only by chainId.
 */
export interface ChainProviderFactory {
  /** Which chain family this factory handles */
  readonly family: ChainFamily;

  /** Human-readable name for debugging */
  readonly name: string;

  /**
   * Whether this factory can create a provider for the given chain config.
   * Allows multiple factories per family (e.g., different EVM implementations).
   */
  supports(config: ChainConfig): boolean;

  /**
   * Create a provider instance for a specific chain.
   * The factory receives the config and an RPC adapter.
   */
  createProvider(
    config: ChainConfig,
    rpc: RpcAdapter
  ): Promise<ChainProvider>;

  /**
   * Optional: declare what chain-specific capabilities the factory
   * supports beyond the base interface. See §5.
   */
  readonly capabilities?: readonly ChainCapabilityDescriptor[];
}

/**
 * Minimal RPC adapter injected into providers — no direct fetch.
 * Mirrors the COW wallet's FetchAdapter pattern.
 */
export interface RpcAdapter {
  request<T = unknown>(params: {
    url: string;
    method: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
  }): Promise<T>;
}

/**
 * The registry holds factories and lazily creates providers per chain.
 *
 * Pattern choice: **Factory Registry** (hybrid of plugin + registry patterns)
 *
 * Rationale:
 * - Pure registry (key → instance) is too static; can't handle multiple
 *   EVM chains from one factory.
 * - Pure plugin (lifecycle events, dependency graph) is overkill for
 *   chain providers which are stateless.
 * - Factory registry gets the best of both: register once per family,
 *   instantiate per chain, cache instances.
 *
 * Trust Wallet uses a compile-time switch (coinDispatcher); we do the
 * same at runtime with factory.supports(config).
 */
export class ChainProviderRegistry {
  private readonly factories: ChainProviderFactory[] = [];
  private readonly providers = new Map<ChainId, ChainProvider>();
  private readonly configs = new Map<ChainId, ChainConfig>();

  /**
   * Register a chain provider factory.
   * Multiple factories can handle the same family — first match wins.
   */
  registerFactory(factory: ChainProviderFactory): void {
    this.factories.push(factory);
  }

  /**
   * Register a chain configuration. Does not create the provider yet.
   */
  registerChain(config: ChainConfig): void {
    this.configs.set(config.chainId, config);
  }

  /**
   * Register multiple chains at once (e.g., from a registry.json equivalent).
   */
  registerChains(configs: readonly ChainConfig[]): void {
    for (const config of configs) {
      this.registerChain(config);
    }
  }

  /**
   * Get or lazily create a provider for a specific chain.
   * Throws if no factory supports the chain.
   */
  async getProvider(chainId: ChainId): Promise<ChainProvider> {
    const cached = this.providers.get(chainId);
    if (cached) return cached;

    const config = this.configs.get(chainId);
    if (!config) {
      throw new UnsupportedChainError(chainId, 'No configuration registered');
    }

    const factory = this.factories.find((f) => f.supports(config));
    if (!factory) {
      throw new UnsupportedChainError(chainId, `No factory supports family "${config.family}"`);
    }

    const rpc = this.createRpcAdapter(config);
    const provider = await factory.createProvider(config, rpc);
    this.providers.set(chainId, provider);
    return provider;
  }

  /**
   * List all registered chain IDs.
   */
  supportedChains(): readonly ChainId[] {
    return [...this.configs.keys()];
  }

  /**
   * Check if a specific chain is supported (has config + matching factory).
   */
  isSupported(chainId: ChainId): boolean {
    const config = this.configs.get(chainId);
    if (!config) return false;
    return this.factories.some((f) => f.supports(config));
  }

  /**
   * Invalidate cached provider (e.g., after RPC URL change).
   */
  evictProvider(chainId: ChainId): void {
    this.providers.delete(chainId);
  }

  private createRpcAdapter(config: ChainConfig): RpcAdapter {
    const urls = config.rpcUrls;
    return {
      async request<T>(params: Parameters<RpcAdapter['request']>[0]): Promise<T> {
        // Implementation would include failover across rpcUrls,
        // request timeout, retry logic, etc.
        const url = params.url || urls[0];
        const response = await fetch(url, {
          method: params.method,
          headers: params.headers as HeadersInit,
          body: params.body ? JSON.stringify(params.body) : undefined,
          signal: params.timeoutMs
            ? AbortSignal.timeout(params.timeoutMs)
            : undefined,
        });
        return response.json() as T;
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. CHAIN-SPECIFIC EXTENSIONS (Capability Pattern)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Problem: Chains have unique features that don't fit the common interface.
 *   - XRPL: trust lines (TrustSet), offers, escrows, payment channels
 *   - Algorand: asset opt-in/opt-out, app opt-in, atomic transfers
 *   - Starknet: account deployment (before first tx), multicall
 *   - Cosmos: IBC transfers, delegation, governance
 *   - EVM: ERC-20 approve, ERC-721 NFTs, contract calls
 *
 * Solution: Capability-based extensions.
 *
 * Inspired by:
 *   - XRPL Wallet Kit's `capabilities` object on adapters
 *   - Dynamic SDK's one-provider-per-chain with chain-typed methods
 *   - Trust Wallet's per-CoinEntry methods (supportsJSONSigning, etc.)
 *
 * The common ChainProvider stays clean. Chain-specific operations are
 * accessed through typed capability interfaces that consumers can query
 * and narrow at runtime.
 */

/**
 * Declares a capability that a chain provider supports.
 */
export interface ChainCapabilityDescriptor {
  readonly name: string;
  readonly description?: string;
}

/**
 * Type-safe capability query. Consumers check for capabilities before
 * accessing chain-specific methods.
 */
export interface CapableChainProvider extends ChainProvider {
  /**
   * Check if this provider supports a specific capability.
   */
  hasCapability<K extends keyof ChainCapabilities>(
    capability: K
  ): this is ChainProvider & ChainCapabilities[K];

  /**
   * Get a typed capability interface, or null if unsupported.
   */
  getCapability<K extends keyof ChainCapabilities>(
    capability: K
  ): ChainCapabilities[K] | null;

  /**
   * List all supported capability names.
   */
  listCapabilities(): readonly (keyof ChainCapabilities)[];
}

/**
 * Registry of all chain-specific capability interfaces.
 * Each chain provider implements the ones it supports.
 *
 * To add a new capability:
 *   1. Define the interface
 *   2. Add it to this map
 *   3. Implement it in the relevant chain provider(s)
 *
 * Consumers never need to know about capabilities they don't use —
 * they don't pollute the base ChainProvider.
 */
export interface ChainCapabilities {
  'xrpl:trustlines': XrplTrustLineCapability;
  'xrpl:offers': XrplOfferCapability;
  'algorand:optin': AlgorandOptInCapability;
  'starknet:account': StarknetAccountCapability;
  'cosmos:staking': CosmosStakingCapability;
  'cosmos:ibc': CosmosIbcCapability;
  'evm:erc20': EvmErc20Capability;
  'evm:erc721': EvmErc721Capability;
  'evm:contractCall': EvmContractCallCapability;
}

// ── XRPL Capabilities ──

export interface XrplTrustLineCapability {
  /**
   * Set or modify a trust line to hold a token.
   * Required before receiving non-XRP tokens on XRPL.
   */
  setTrustLine(params: {
    account: string;
    currency: string;
    issuer: string;
    limit: string;
    noRipple?: boolean;
  }): Promise<UnsignedTransaction>;

  /**
   * Get all trust lines for an account.
   */
  getTrustLines(account: string): Promise<
    readonly {
      currency: string;
      issuer: string;
      balance: string;
      limit: string;
      noRipple: boolean;
    }[]
  >;

  /**
   * Remove a trust line (set limit to 0 with zero balance).
   */
  removeTrustLine(params: {
    account: string;
    currency: string;
    issuer: string;
  }): Promise<UnsignedTransaction>;
}

export interface XrplOfferCapability {
  createOffer(params: {
    account: string;
    takerGets: { currency: string; issuer?: string; value: string };
    takerPays: { currency: string; issuer?: string; value: string };
  }): Promise<UnsignedTransaction>;

  cancelOffer(params: {
    account: string;
    offerSequence: number;
  }): Promise<UnsignedTransaction>;

  getOffers(account: string): Promise<readonly unknown[]>;
}

// ── Algorand Capabilities ──

export interface AlgorandOptInCapability {
  /**
   * Opt-in to receive an ASA (Algorand Standard Asset).
   * Required before an account can hold a non-Algo asset.
   */
  optInAsset(params: {
    account: string;
    assetId: number;
  }): Promise<UnsignedTransaction>;

  /**
   * Opt-out of an ASA (close out remaining balance to creator).
   */
  optOutAsset(params: {
    account: string;
    assetId: number;
    closeTo: string;
  }): Promise<UnsignedTransaction>;

  /**
   * Opt-in to an application (smart contract).
   */
  optInApp(params: {
    account: string;
    appId: number;
  }): Promise<UnsignedTransaction>;

  /**
   * Check if account has opted in to an asset.
   */
  isOptedIn(account: string, assetId: number): Promise<boolean>;
}

// ── Starknet Capabilities ──

export interface StarknetAccountCapability {
  /**
   * Deploy an account contract. Starknet requires explicit account deployment
   * before the first transaction (counterfactual deployment).
   */
  deployAccount(params: {
    address: string;
    publicKey: Uint8Array;
    classHash: string;
  }): Promise<UnsignedTransaction>;

  /**
   * Check if an account is already deployed.
   */
  isDeployed(address: string): Promise<boolean>;

  /**
   * Build a multicall transaction (batch multiple calls in one tx).
   */
  buildMulticall(calls: readonly StarknetCall[]): Promise<UnsignedTransaction>;
}

export interface StarknetCall {
  readonly contractAddress: string;
  readonly entrypoint: string;
  readonly calldata: readonly string[];
}

// ── Cosmos Capabilities ──

export interface CosmosStakingCapability {
  delegate(params: {
    delegator: string;
    validator: string;
    amount: bigint;
  }): Promise<UnsignedTransaction>;

  undelegate(params: {
    delegator: string;
    validator: string;
    amount: bigint;
  }): Promise<UnsignedTransaction>;

  claimRewards(params: {
    delegator: string;
    validator: string;
  }): Promise<UnsignedTransaction>;

  getDelegations(delegator: string): Promise<
    readonly {
      validator: string;
      amount: bigint;
      rewards: bigint;
    }[]
  >;
}

export interface CosmosIbcCapability {
  ibcTransfer(params: {
    sender: string;
    receiver: string;
    sourceChannel: string;
    asset: AssetId;
    amount: bigint;
    timeoutHeight?: bigint;
    timeoutTimestamp?: bigint;
    memo?: string;
  }): Promise<UnsignedTransaction>;
}

// ── EVM Capabilities ──

export interface EvmErc20Capability {
  approve(params: {
    owner: string;
    spender: string;
    tokenAddress: string;
    amount: bigint;
  }): Promise<UnsignedTransaction>;

  getAllowance(params: {
    owner: string;
    spender: string;
    tokenAddress: string;
  }): Promise<bigint>;
}

export interface EvmErc721Capability {
  transferNft(params: {
    from: string;
    to: string;
    contractAddress: string;
    tokenId: bigint;
  }): Promise<UnsignedTransaction>;

  getNfts(owner: string): Promise<
    readonly {
      contractAddress: string;
      tokenId: bigint;
      tokenUri?: string;
    }[]
  >;
}

export interface EvmContractCallCapability {
  /**
   * Build an arbitrary contract call transaction.
   */
  callContract(params: {
    from: string;
    contractAddress: string;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
    value?: bigint;
  }): Promise<UnsignedTransaction>;

  /**
   * Read-only contract call (no transaction needed).
   */
  readContract<T = unknown>(params: {
    contractAddress: string;
    abi: readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  }): Promise<T>;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. ABSTRACT BASE PROVIDER (DRY helper for implementors)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Base class that simplifies implementing CapableChainProvider.
 * Concrete providers extend this, implement the abstract methods,
 * and register capabilities in the constructor.
 *
 * Modeled after Trust Wallet's CoinEntry base class which each
 * blockchain family (Bitcoin::Entry, Ethereum::Entry, etc.) extends.
 */
export abstract class BaseChainProvider implements CapableChainProvider {
  abstract readonly chainId: ChainId;
  abstract readonly displayName: string;

  private readonly _capabilities = new Map<string, unknown>();

  protected registerCapability<K extends keyof ChainCapabilities>(
    name: K,
    impl: ChainCapabilities[K]
  ): void {
    this._capabilities.set(name, impl);
  }

  hasCapability<K extends keyof ChainCapabilities>(
    capability: K
  ): this is ChainProvider & ChainCapabilities[K] {
    return this._capabilities.has(capability);
  }

  getCapability<K extends keyof ChainCapabilities>(
    capability: K
  ): ChainCapabilities[K] | null {
    return (this._capabilities.get(capability) as ChainCapabilities[K]) ?? null;
  }

  listCapabilities(): readonly (keyof ChainCapabilities)[] {
    return [...this._capabilities.keys()] as (keyof ChainCapabilities)[];
  }

  // ── Abstract methods providers must implement ──

  abstract deriveAddress(seed: Uint8Array, index: number): Promise<DerivedAddress>;
  abstract getBalance(address: string): Promise<BalanceResult>;
  abstract estimateFee(params: TransactionParams): Promise<FeeEstimate>;
  abstract buildTransaction(params: TransactionParams): Promise<UnsignedTransaction>;
  abstract signTransaction(
    unsignedTx: UnsignedTransaction,
    privateKey: Uint8Array
  ): Promise<SignedTransaction>;
  abstract broadcastTransaction(signedTx: SignedTransaction): Promise<string>;
  abstract getTransactionHistory(query: TxHistoryQuery): Promise<TxHistoryPage>;
  abstract getTransactionStatus(txHash: string): Promise<TransactionReceipt>;
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. EXAMPLE: EVM PROVIDER FACTORY
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Demonstrates how one factory handles ALL EVM chains — exactly like
 * Trust Wallet's Ethereum::Entry handles 40+ EVM chains differentiated
 * only by chainId.
 */
export const EvmProviderFactory: ChainProviderFactory = {
  family: 'evm',
  name: 'EVM Provider (viem-based)',

  capabilities: [
    { name: 'evm:erc20', description: 'ERC-20 approve/allowance' },
    { name: 'evm:erc721', description: 'ERC-721 NFT transfers' },
    { name: 'evm:contractCall', description: 'Arbitrary contract calls' },
  ],

  supports(config: ChainConfig): boolean {
    return config.family === 'evm';
  },

  async createProvider(
    config: ChainConfig,
    _rpc: RpcAdapter
  ): Promise<ChainProvider> {
    // In real implementation, this would create a viem client
    // using config.rpcUrls and config.params.evmChainId.
    //
    // All EVM chains share the SAME code — only the chain config differs.
    // This is the Trust Wallet insight: 40+ EVM chains, one Entry class.
    throw new Error(
      `EvmProvider stub for ${config.chainId}. ` +
        `Real impl uses viem with chainId=${config.params['evmChainId']}`
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 8. USAGE EXAMPLE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How a consuming application would wire everything up.
 */
async function example() {
  const registry = new ChainProviderRegistry();

  // Register factories (one per chain family)
  registry.registerFactory(EvmProviderFactory);
  // registry.registerFactory(SolanaProviderFactory);
  // registry.registerFactory(XrplProviderFactory);
  // registry.registerFactory(BitcoinProviderFactory);

  // Register chain configs (from a JSON registry like Trust Wallet's)
  registry.registerChains([
    {
      chainId: 'evm:1',
      family: 'evm',
      name: 'Ethereum',
      symbol: 'ETH',
      decimals: 18,
      slip44: 60,
      derivationPath: "m/44'/60'/0'/0/{index}",
      curve: 'secp256k1',
      rpcUrls: ['https://eth-mainnet.g.alchemy.com/v2/...'],
      explorerUrl: 'https://etherscan.io/tx/{tx}',
      params: { evmChainId: 1 },
    },
    {
      chainId: 'evm:137',
      family: 'evm',
      name: 'Polygon',
      symbol: 'POL',
      decimals: 18,
      slip44: 60,
      derivationPath: "m/44'/60'/0'/0/{index}",
      curve: 'secp256k1',
      rpcUrls: ['https://polygon-rpc.com'],
      explorerUrl: 'https://polygonscan.com/tx/{tx}',
      params: { evmChainId: 137 },
    },
    // ... add more chains from registry.json
  ]);

  // Get a provider — lazy instantiation
  const ethProvider = await registry.getProvider('evm:1');

  // Use the universal interface
  const balance = await ethProvider.getBalance('0x...');
  console.log('ETH balance:', balance.native.amount);

  // Check for chain-specific capabilities
  if ('getCapability' in ethProvider) {
    const capable = ethProvider as CapableChainProvider;
    const erc20 = capable.getCapability('evm:erc20');
    if (erc20) {
      const allowance = await erc20.getAllowance({
        owner: '0x...',
        spender: '0x...',
        tokenAddress: '0x...',
      });
      console.log('Allowance:', allowance);
    }
  }

  // Similarly for XRPL trust lines:
  // const xrplProvider = await registry.getProvider('xrpl:mainnet');
  // const capable = xrplProvider as CapableChainProvider;
  // const trustlines = capable.getCapability('xrpl:trustlines');
  // if (trustlines) {
  //   await trustlines.setTrustLine({ ... });
  // }
}

// ─────────────────────────────────────────────────────────────────────────────
// 9. ERROR TYPES
// ─────────────────────────────────────────────────────────────────────────────

export class UnsupportedChainError extends Error {
  readonly code = 'UNSUPPORTED_CHAIN' as const;
  constructor(
    readonly chainId: string,
    reason?: string
  ) {
    super(`Unsupported chain: ${chainId}${reason ? ` — ${reason}` : ''}`);
    this.name = 'UnsupportedChainError';
  }
}

export class InsufficientBalanceError extends Error {
  readonly code = 'INSUFFICIENT_BALANCE' as const;
  constructor(
    readonly chainId: ChainId,
    readonly required: bigint,
    readonly available: bigint
  ) {
    super(
      `Insufficient balance on ${chainId}: need ${required}, have ${available}`
    );
    this.name = 'InsufficientBalanceError';
  }
}

export class BroadcastError extends Error {
  readonly code = 'BROADCAST_FAILED' as const;
  constructor(
    readonly chainId: ChainId,
    readonly cause: unknown
  ) {
    super(`Broadcast failed on ${chainId}: ${String(cause)}`);
    this.name = 'BroadcastError';
  }
}

export class FeeEstimationError extends Error {
  readonly code = 'FEE_ESTIMATION_FAILED' as const;
  constructor(
    readonly chainId: ChainId,
    readonly cause: unknown
  ) {
    super(`Fee estimation failed on ${chainId}: ${String(cause)}`);
    this.name = 'FeeEstimationError';
  }
}

export class ProviderNotReadyError extends Error {
  readonly code = 'PROVIDER_NOT_READY' as const;
  constructor(
    readonly chainId: ChainId,
    reason?: string
  ) {
    super(`Provider not ready for ${chainId}${reason ? `: ${reason}` : ''}`);
    this.name = 'ProviderNotReadyError';
  }
}
