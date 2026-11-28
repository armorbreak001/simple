/**
 * Signed relay fetch for agents — re-exports from @superdupersimple/agent.
 *
 * This file exists for backward compatibility with scripts that import
 * from "./lib/signed-fetch". New code should import directly from
 * "@superdupersimple/agent" or "@superdupersimple/agent/relay".
 */
export { createSignedFetch as createSignedRelayFetch } from "../../packages/agent/src/relay.js";
