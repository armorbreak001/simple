/**
 * Content script — bridges the in-page provider (inpage.ts) with the
 * background service worker via chrome.runtime messaging.
 *
 * Runs in the content script isolated world. Communicates with the
 * page via window.postMessage and with the background via chrome.runtime.
 */
import { defineContentScript } from "wxt/sandbox";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  world: "ISOLATED",

  main() {
    // Inject the inpage provider script into the page context
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("/inpage.js");
    (document.head || document.documentElement).appendChild(script);
    script.onload = () => script.remove();

    // Forward requests from inpage → background
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      if (event.data?.type !== "SIMPLE_PROVIDER_REQUEST") return;

      const { id, method, params } = event.data;
      const origin = window.location.origin;

      chrome.runtime.sendMessage(
        { type: "DAPP_REQUEST", id, method, params, origin },
        (response) => {
          // Handle disconnected or dead service worker
          if (chrome.runtime.lastError || !response) {
            window.postMessage(
              {
                type: "SIMPLE_PROVIDER_RESPONSE",
                id,
                error: {
                  code: -32603,
                  message: chrome.runtime.lastError?.message ?? "Extension not ready",
                },
              },
              window.location.origin,
            );
            return;
          }
          window.postMessage(
            { type: "SIMPLE_PROVIDER_RESPONSE", id, ...response },
            window.location.origin,
          );
        },
      );
    });

    // Forward events from background → inpage
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === "DAPP_EVENT") {
        window.postMessage(
          { type: "SIMPLE_PROVIDER_EVENT", eventName: msg.eventName, data: msg.data },
          window.location.origin,
        );
      }
    });
  },
});
