// No HTTP endpoint: only Cloudflare's scheduled event can dispatch a retry.
const API = "https://api.github.com/repos/shark-2000/aquavault-infra/actions/workflows/oci-capacity-retry.yml";
const RECENT_MS = 10 * 60 * 1000;

export async function tick(env, request = fetch, now = Date.now()) {
  if (!env.GITHUB_DISPATCH_TOKEN) throw new Error("Missing GITHUB_DISPATCH_TOKEN");
  const headers = {
    Authorization: "Bearer " + env.GITHUB_DISPATCH_TOKEN,
    Accept: "application/vnd.github+json",
    "User-Agent": "Aquavault-OCI-Cron",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json"
  };
  const read = async (url) => {
    const r = await request(url, { headers });
    if (!r.ok) throw new Error("GitHub read failed: HTTP " + r.status);
    return r.json();
  };
  const workflow = await read(API);
  if (workflow.state !== "active") return "workflow disabled; no dispatch";

  const { workflow_runs } = await read(API + "/runs?branch=main&per_page=10");
  if (!Array.isArray(workflow_runs)) throw new Error("Unexpected GitHub runs response");
  const recent = workflow_runs.some(run => {
    if (run.status === "in_progress") return true;
    if (run.conclusion === "skipped" || run.conclusion === "cancelled") return false;
    const timestamp = Date.parse(run.run_started_at || run.created_at);
    return Number.isFinite(timestamp) && now - timestamp < RECENT_MS;
  });
  if (recent) return "recent or running retry; no dispatch";

  const result = await request(API + "/dispatches", {
    method: "POST",
    headers,
    body: JSON.stringify({ ref: "main", inputs: { source: "cloudflare" } })
  });
  if (!result.ok) throw new Error("GitHub dispatch failed: HTTP " + result.status);
  return "retry dispatched";
}

export default {
  async scheduled(_controller, env) {
    console.log(await tick(env));
  },
};
