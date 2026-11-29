/**
 * GitHub API client for Cloudflare Workers.
 * Uses the GitHub REST API directly (no octokit dependency).
 */

import type { Env } from "./index.js";

export function github(env: Env) {
  const BASE = "https://api.github.com";
  const repo = env.GITHUB_REPO;

  async function api(path: string, opts?: { method?: string; body?: any }): Promise<any> {
    const url = path.startsWith("http") ? path : `${BASE}/repos/${repo}${path}`;
    const resp = await fetch(url, {
      method: opts?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "simple-agent-worker",
        ...(opts?.body ? { "Content-Type": "application/json" } : {}),
      },
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`GitHub API ${resp.status} ${path}: ${text.slice(0, 500)}`);
    }
    const text = await resp.text();
    return text ? JSON.parse(text) : null;
  }

  return {
    // Issues
    listIssues: (params?: string) => api(`/issues?state=open&${params ?? ""}`),
    getIssue: (n: number) => api(`/issues/${n}`),
    createIssue: (title: string, body: string, labels?: string[]) =>
      api("/issues", { method: "POST", body: { title, body, labels } }),
    commentOnIssue: (n: number, body: string) =>
      api(`/issues/${n}/comments`, { method: "POST", body: { body } }),
    addLabels: (n: number, labels: string[]) =>
      api(`/issues/${n}/labels`, { method: "POST", body: { labels } }),
    removeLabel: (n: number, label: string) =>
      api(`/issues/${n}/labels/${encodeURIComponent(label)}`, { method: "DELETE" }).catch(() => null),
    closeIssue: (n: number) =>
      api(`/issues/${n}`, { method: "PATCH", body: { state: "closed" } }),

    // Pull Requests
    getPR: (n: number) => api(`/pulls/${n}`),
    listPRFiles: (n: number) => api(`/pulls/${n}/files`),
    createPR: (title: string, head: string, base: string, body: string) =>
      api("/pulls", { method: "POST", body: { title, head, base, body, draft: true } }),
    submitReview: (n: number, body: string, event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT") =>
      api(`/pulls/${n}/reviews`, { method: "POST", body: { body, event } }),
    mergePR: (n: number) =>
      api(`/pulls/${n}/merge`, { method: "PUT", body: { merge_method: "squash" } }),

    // Contents (for reading files and creating branches)
    getFile: (path: string, ref?: string) =>
      api(`/contents/${path}${ref ? `?ref=${ref}` : ""}`).catch(() => null),
    getRef: (ref: string) => api(`/git/ref/${ref}`),
    createRef: (ref: string, sha: string) =>
      api("/git/refs", { method: "POST", body: { ref, sha } }),
    createOrUpdateFile: (path: string, message: string, content: string, branch: string, sha?: string) =>
      api(`/contents/${path}`, {
        method: "PUT",
        body: { message, content: btoa(content), branch, ...(sha ? { sha } : {}) },
      }),

    // Checks
    listCheckRuns: (ref: string) => api(`/commits/${ref}/check-runs`),

    // Raw API
    api,
  };
}
