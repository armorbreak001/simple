import { defineConfig } from "wxt";

export default defineConfig({
  srcDir: "src",
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Simple",
    description: "A friendly dollar wallet",
    permissions: ["storage", "alarms"],
    host_permissions: [
      "https://brale.network/*",
      "https://simple-relay.brale-net.workers.dev/*",
      "https://simple-directory.brale-net.workers.dev/*",
      "https://simple-lighthouse.brale-net.workers.dev/*",
      "https://rpc.radiustech.xyz/*",
      "https://mainnet.base.org/*",
      "https://swap.stablecoin.xyz/*",
    ],
    action: {
      default_popup: "popup.html",
      default_icon: {
        "16": "icon/16.png",
        "32": "icon/32.png",
        "48": "icon/48.png",
        "128": "icon/128.png",
      },
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'none';",
    },
    web_accessible_resources: [
      {
        resources: ["inpage.js"],
        matches: ["<all_urls>"],
      },
    ],
  },
  vite: () => ({
    esbuild: {
      // Strip console.log/info/debug from production builds (M3 fix).
      // console.warn and console.error are preserved.
      pure: process.env.NODE_ENV === "production"
        ? ["console.log", "console.info", "console.debug"]
        : undefined,
    },
  }),
});
