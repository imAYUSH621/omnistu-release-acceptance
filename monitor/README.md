# Off-box monitor

GitHub's machines probe the public surfaces of the deployment, so a host that is down is reported by
something that is not on the host.

- `check.mjs` - reads `targets.json`, probes each URL, compares the status to what it should be, and reads
  the heartbeat the previous run wrote. It prints one line per check (name and status code, never a body),
  writes `monitor-result.md` for the alert, and exits non-zero when anything failed.
- `.github/workflows/monitor.yml` - runs it every 15 minutes and on demand, commits `heartbeat.json` after
  every run, and opens or updates one issue when a check fails.

**The heartbeat is the point.** GitHub disables scheduled workflows on a repository that goes quiet, and a
monitor that stops silently is worse than no monitor. So every run writes `heartbeat.json`, and every run
fails when the previous heartbeat is older than two intervals: silence becomes a failure the next time the
workflow does run. The heartbeat commit also keeps the repository active, which is what stops the 60-day
disable in the first place - the two mechanisms cover different halves of the same failure.

Run it by hand: `node monitor/check.mjs`. Add a surface by adding a line to `targets.json` - a name, a URL,
and the status it must answer.
