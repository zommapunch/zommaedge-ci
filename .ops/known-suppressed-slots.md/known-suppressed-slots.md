# Known suppressed slots (job-health exceptions)

Dated 31 Dec 2026. **Review: 15 Jan 2027.**

job-health reports a row as missing when no run of that workflow started at its slot. Three rows
legitimately produce no run: the Worker suppresses a dispatch while an earlier run of the same
workflow is still going, and that earlier run is a loop that is doing the work at that moment. The
check cannot tell that apart from a row that never fired, so it lists them every day it happens.

| workflow | slots affected | why no run starts | evidence, 30 Dec |
|---|---|---|---|
| contrib-live | 11:30 and 15:10 | the 09:05 row starts a loop that publishes every two minutes and stops at the session's end | run 06:00:30Z-10:10:30Z was in flight at 15:10 IST (09:40Z) |
| gex-push | 14:50 | the 09:14 row starts a loop that runs to the close | run 06:00:27Z-10:15:03Z was in flight at 14:50 IST (09:20Z) |
| term-intraday | 14:45 | the 12:50 and 12:55 rows start loops that run to the close | runs 05:35:28Z-10:27:48Z and 07:25:29Z-10:28:20Z both in flight at 14:45 IST (09:15Z) |

**Not on this list, and not to be added without evidence.** oi-chain 20:00 and oirec 12:55 on
30 Dec were real misses: oirec lost every pull to a 403 until the 09:26 hand dispatch, and the
oi-chain row did not start at all.

**What the review is for.** Either teach job-health to treat a slot as covered when a run of the
same workflow was in flight at that instant, and delete this file; or move those rows off slots the
loops already cover. A line added here without the in-flight run behind it would be silence with a
date on it, which is worse than an alarm.
