#!/usr/bin/env node
// The off-box monitor. Runs on GitHub's machines, never on the host it watches.
//
// Why this file exists: the only health checks we had ran on the box itself, so the failures that matter
// most - the box unreachable, Caddy down, the stack not booted - were the ones nothing could report.
//
// It does two jobs and keeps them separate on purpose:
//   1. probe every public surface in targets.json and compare the status to what it should be;
//   2. read the heartbeat the previous run wrote, and fail when it is older than two intervals - a monitor
//      that stops running is worse than no monitor, and GitHub disables scheduled workflows on a quiet
//      repository, so the silence has to be a failure and not an absence.
//
// It prints one line per check (name and status code, never a body), writes the summary the workflow puts
// in its issue, and exits non-zero when anything failed. No dependencies, no secrets.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const config = JSON.parse(readFileSync(join(here, "targets.json"), "utf8"));
const intervalMinutes = Number(process.env.MONITOR_INTERVAL_MINUTES ?? config.interval_minutes ?? 15);
const timeoutMs = Number(config.timeout_ms ?? 15000);

const results = [];
for (const target of config.targets) {
  const started = Date.now();
  try {
    const res = await fetch(target.url, {
      method: target.method ?? "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const expected = Array.isArray(target.expect) ? target.expect : [target.expect];
    results.push({
      name: target.name,
      url: target.url,
      status: res.status,
      ok: expected.includes(res.status),
      expected: expected.join("|"),
      ms: Date.now() - started,
    });
  } catch (e) {
    results.push({
      name: target.name,
      url: target.url,
      status: "unreachable",
      ok: false,
      expected: String(target.expect),
      ms: Date.now() - started,
      detail: e instanceof Error ? e.message : String(e),
    });
  }
}

// The heartbeat is written by the workflow after this runs. Reading the previous one is how a gap in the
// schedule becomes visible: the next run that does happen reports the silence.
let heartbeat = null;
try {
  const hb = JSON.parse(readFileSync(join(root, "heartbeat.json"), "utf8"));
  const at = Date.parse(hb.at);
  const ageMinutes = Number.isFinite(at) ? Math.round((Date.now() - at) / 60000) : null;
  heartbeat = { at: hb.at ?? null, ageMinutes, stale: ageMinutes === null || ageMinutes > intervalMinutes * 2 };
} catch {
  heartbeat = { at: null, ageMinutes: null, stale: true };
}

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  const line = `${r.ok ? "ok  " : "FAIL"}  ${String(r.status).padEnd(11)} ${r.name.padEnd(28)} ${r.url}`;
  console.log(`${line}  (expected ${r.expected}, ${r.ms} ms)${r.detail ? `  ${r.detail}` : ""}`);
}
if (heartbeat.stale) {
  console.log(`FAIL  ${"stale".padEnd(11)} ${"monitor heartbeat".padEnd(28)} last run ${heartbeat.at ?? "never"} (${heartbeat.ageMinutes ?? "?"} min ago, allowed ${intervalMinutes * 2})`);
}
console.log(`\n${results.length} checks, ${failed.length} failed, heartbeat ${heartbeat.stale ? "STALE" : "fresh"}`);

// The machine-readable record of the run. The decision rules read this instead of probing again, so there
// is one probe and one place the rules live. One object per run: a probe that never answered keeps
// status "unreachable" and carries its detail, because "unreachable" and "answered 500" are different
// failures and a status code alone cannot tell them apart.
// Lateness: how long after its cron slot a scheduled run actually started. One run says nothing; a week of
// them is a distribution, and that is the only way to learn what GitHub's queue really costs. A manual
// dispatch has no slot, so both fields are null there rather than zero.
const nowDate = new Date();
const scheduled = process.env.GITHUB_EVENT_NAME === "schedule";
const slotMs = intervalMinutes * 60 * 1000;
const scheduledAt = scheduled ? new Date(Math.floor(nowDate.getTime() / slotMs) * slotMs) : null;

const record = {
  check_id: config.check_id ?? "omnistu-public-surfaces",
  at: nowDate.toISOString(),
  scheduled_at: scheduledAt ? scheduledAt.toISOString() : null,
  lateness_s: scheduledAt ? Math.round((nowDate.getTime() - scheduledAt.getTime()) / 1000) : null,
  location: "github-actions:" + (process.env.RUNNER_OS ?? "unknown").toLowerCase(),
  ...(process.env.RELEASE ? { release: process.env.RELEASE } : {}),
  surfaces: results.map((r) => ({
    name: r.name,
    url: r.url,
    status: r.status,
    ok: r.ok,
    ms: r.ms,
    ...(r.detail ? { detail: r.detail } : {}),
  })),
  heartbeat: { at: heartbeat.at, age_minutes: heartbeat.ageMinutes, stale: heartbeat.stale },
};
writeFileSync(join(here, "results.json"), `${JSON.stringify(record, null, 2)}\n`);

const summary = [
  ...results.map((r) => `- ${r.ok ? "ok" : "**FAIL**"} \`${r.status}\` ${r.name} <${r.url}> (expected ${r.expected})`),
  ...(heartbeat.stale ? [`- **FAIL** monitor heartbeat: last run ${heartbeat.at ?? "never"}, ${heartbeat.ageMinutes ?? "?"} minutes ago (allowed ${intervalMinutes * 2})`] : []),
].join("\n");
writeFileSync(join(root, "monitor-result.md"), `Run ${process.env.GITHUB_RUN_ID ?? "local"} at ${new Date().toISOString()}\n\n${summary}\n`);

process.exit(failed.length === 0 && !heartbeat.stale ? 0 : 1);
