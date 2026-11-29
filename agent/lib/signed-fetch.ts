/**
 * Signed relay fetch for agents — re-exports from @s-i-m-p-l-e/agent.
 *
 * This file exists for backward compatibility with scripts that import
 * from "./lib/signed-fetch". New code should import directly from
 * "@s-i-m-p-l-e/agent" or "@s-i-m-p-l-e/agent/relay".
 */
export { createSignedFetch as createSignedRelayFetch } from "../../packages/agent/src/relay.js";
