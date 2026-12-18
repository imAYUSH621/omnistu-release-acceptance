# Off-box monitor

GitHub's machines probe the public surfaces of the deployment, so a host that is down is reported by
something that is not on the host.

- `check.mjs` - reads `targets.json`, probes each URL, compares the status to what it should be, and reads
  the heartbeat the previous run wrote. It prints one line per check (name and status code, never a body),
  writes `monitor-result.md` for the alert, and exits non-zero when anything failed.
- `.github/workflows/monitor.yml` - runs it every **5 minutes** and on demand, commits `heartbeat.json`,
  `monitor/results.json` and `monitor-result.md` after every run, and opens or updates one issue when a
  check fails.

**Why five minutes and not fifteen.** Five is the floor GitHub's cron allows. The alerting packet budgets
10 minutes end to end, and the arithmetic only fits at five: 5 (interval) + 0.25 (probe, at the 15-second
timeout on a single surface) + 2.25 (the whole run) = 7.5 minutes, which leaves 150 seconds of room for
GitHub's queue. At `*/15` the same sum is 17.25 minutes before the queue is counted at all, which blows the
limit by itself. If the schedule ever moves back out, the packet's number has to move with it.

**The record.** `monitor/results.json` is one object per run - `check_id`, `at`, `scheduled_at`,
`lateness_s`, `location`, an optional `release`, a `heartbeat` block, and a `surfaces` array of `{name, url, status, ok, ms}`. A probe that never
answered keeps `status: "unreachable"` and carries a `detail` string, because "unreachable" and "answered
500" are different failures and a status code alone cannot tell them apart. The decision rules read this
file rather than probing again: one probe, one place the rules live, and the rules stay private.

`scheduled_at` is the cron slot the run belongs to and `lateness_s` is how far after it the run actually
started; both are null on a manual dispatch, because a dispatch has no slot. One run's lateness is an
anecdote - a week of them is a distribution, and that is the only honest way to know what the queue costs
at peak.

**The heartbeat is the point.** GitHub disables scheduled workflows on a repository that goes quiet, and a
monitor that stops silently is worse than no monitor. So every run writes `heartbeat.json`, and every run
fails when the previous heartbeat is older than two intervals: silence becomes a failure the next time the
workflow does run. The heartbeat commit also keeps the repository active, which is what stops the 60-day
disable in the first place - the two mechanisms cover different halves of the same failure.

Run it by hand: `node monitor/check.mjs`. Add a surface by adding a line to `targets.json` - a name, a URL,
and the status it must answer.
