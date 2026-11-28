export default {
  async fetch(request: Request, env: { ASSETS: Fetcher }): Promise<Response> {
    const url = new URL(request.url);

    // /extension → placeholder until Chrome Web Store listing is live
    if (url.pathname === "/extension") {
      return new Response(
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>simple — extension</title><style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#000;color:#fff;min-height:100vh;display:flex;flex-direction:column;justify-content:center;padding:0 32px}main{max-width:440px}h1{font-size:15px;font-weight:400;color:#8a8a8a;margin-bottom:32px}h2{font-size:24px;font-weight:500;margin-bottom:12px}p{color:#999;font-size:15px;line-height:1.6;margin-bottom:24px}a{color:#fff}.dim{color:#8a8a8a;text-decoration:none}.dim:hover{color:#bbb}</style></head><body><main><h1><a href="/" class="dim">the simple wallet</a> / extension</h1><h2>coming soon</h2><p>the chrome extension is in review. check back shortly, or <a href="https://github.com/superdupersimple/simple">build from source</a>.</p><p><a href="/" class="dim">← home</a></p></main></body></html>',
        { headers: { "Content-Type": "text/html;charset=utf-8" } },
      );
    }

    // /mcp → human-friendly MCP page
    if (url.pathname === "/mcp") {
      const asset = new URL("/mcp.html", url.origin);
      return env.ASSETS.fetch(new Request(asset.toString(), request));
    }

    // Try serving the static asset, catch errors
    try {
      const res = await env.ASSETS.fetch(request);
      // Cloudflare assets returns a 200 with empty body for missing files in some configs,
      // or throws. Check content-type to detect the default error page.
      if (res.status === 404 || res.status >= 500) {
        return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
      }
      return res;
    } catch {
      return new Response("not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    }
  },
};
