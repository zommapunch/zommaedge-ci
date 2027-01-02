// zommaedge dispatcher: one cron tick every 5 min, a fixed due table, no state.
// A row fires on the single 5-minute tick that lands inside [due, due+5) IST.
//
// Field notes, kept next to the rows because each of these cost an hour to rediscover:
//   coverWindowMin - the age test compares against a run's created_at, NOT the moment it
//     finished. On a long-running loop the created_at is hours old by the time it ends, so a
//     success never covers a late slot whatever this number says: the row fires when nothing
//     is live. Tuning this will not shorten or lengthen a backstop on a loop job - move the
//     row's time instead. Found with a harness on 31 Dec, not by reading the table.
//   mustReach - a live run only covers a row if its own start plus min(runCapMin, 360)
//     minutes reaches this time. GitHub kills any job 360 minutes after its own start, which
//     is the ceiling that matters; a row naming a longer cap cannot buy a later reach.
//   The last useful gex-push slot of the day is 14:55, not 15:20: scripts/gex_push.py
//     refuses any start at or after LAST_MIN 14:59 and exits green having recorded nothing,
//     so a later row would be a backstop that reports success.
const IST_OFFSET_MS = 5.5 * 3600 * 1000;

const DUE = [
  // Field note: an EVERY-row's start minute has to be a multiple of 5. The cron is */5, and
  // rowIsDue tests (c.minutes - due) % row.every === 0, so a start off the grid (07:17, 09:14
  // with every) can never satisfy it - the row is accepted, deployed, and never fires. Plain
  // rows (no every) are fine off the grid: their window is due..due+5, so 09:14 fires at 09:15.
  { ist: '08:00', repo: 'zommapunch/zommaedge-ci', workflow: 'events-major-weekly.yml', ref: 'main',
    inputs: {}, dow: 1, note: 'major events calendar weekly (RBI MPC / Fed FOMC / SEBI) -> deliv/events-major.json', coverWindowMin: 180 },
  // 31 Dec: the two chart-alerts rows are gone (08:50 and 11:00, both inputs mode 'loop'). The
  // workflow became a hand tool on 30 Dec 15:21 IST (ci fc5a59c): its mode input is now a choice of
  // once/test/dry, and the file says not to dispatch it in loop mode. A row still sending 'loop' is
  // rejected by GitHub with 422, which creates no run and says nothing - the same shape as the MCX
  // rows that demanded an input nothing sent. On 31 Dec the 08:50 tick dispatched world-feed and
  // produced no chart-alerts run at all, and the health check reported it as a missing start. The
  // session check now rides the minute recorder: scripts/chart_alerts.py --once runs inside every
  // oirec pull, which is visible in that run's log as "chart alerts took 0.8s rc=0". A daily row
  // dispatching the hand tool once would not be the session loop these rows existed for.

  { ist: '09:14', repo: 'zommapunch/zommaedge-ci', workflow: 'gex-push.yml', ref: 'main',
    inputs: { mode: 'file' }, mustReach: '15:45', note: 'gex-push mode=file (session start)', coverWindowMin: 60 },
  { ist: '11:30', repo: 'zommapunch/zommaedge-ci', workflow: 'gex-push.yml', ref: 'main',
    inputs: { mode: 'loop' }, mustReach: '15:45', note: 'gex-push morning cover: if the 09:14 dispatch itself failed (5xx, token hiccup) this is the only restart before 14:50. Skipped on a healthy day - the guard sees the 09:14 loop alive and, with its cap at 15:14, mustReach makes it fire into the tail instead of skipping blind', coverWindowMin: 60 },
  { ist: '14:50', repo: 'zommapunch/zommaedge-ci', workflow: 'gex-push.yml', ref: 'main',
    inputs: { mode: 'loop' }, mustReach: '15:45', note: 'gex-push handover: the loop now exits by itself at 14:59 (planned handover, not a platform kill) and this run is queued behind it, so the gap is seconds. mustReach is the backstop for the case where the self-exit does not happen: GitHub kills any job 360 min after its own start, so a 09:14 start dies 15:14 with 31 min of session left (24 Dec: the live price stopped at 15:14 and the page carried it into the close)', coverWindowMin: 60 },
  { ist: '14:55', repo: 'zommapunch/zommaedge-ci', workflow: 'gex-push.yml', ref: 'main',
    inputs: { mode: 'loop' }, mustReach: '15:45', coverWindowMin: 5, note: 'gex-push tail, added 31 Dec: 14:50 was the last row of the day, so a run that died after 14:50 left the close uncovered with nothing left to fire. 14:55 and not later because scripts/gex_push.py refuses any start at or after LAST_MIN 14:59 - a 15:20 row would dispatch, print "after the 14:59 handover; exiting" and end green having recorded nothing. coverWindowMin 5, not 60: the 09:15 run ends at its 330-minute hard stop around 14:45, and a 60-minute window would read that success as covering this slot - the same defect the oirec 15:45 row carries the same fix for' },
  { ist: '08:30', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'pre-open chain refresh: the page is current before 09:15, which nothing else does (the 08:15 pull feeds the brief, not the oi branch). This was the one QStash clock with no Worker equivalent. The 09:14 row then cancels it and takes over - oi-chain runs with cancel-in-progress, and a 08:30 start caps at 11:34, so mustReach fires the 09:14 row', coverWindowMin: 45 },
  { ist: '09:14', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'oi-chain session start (punctual; the ci copy replaces GitHub cron)', coverWindowMin: 60 },
  { ist: '11:05', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'oi-chain restart (guard skips it while one is running)', coverWindowMin: 60 },
  { ist: '12:55', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'oi-chain restart 2 - the loop needs this one to reach a 15:45 close', coverWindowMin: 60 },
  { ist: '18:15', repo: 'zommapunch/zommaedge-ci', workflow: 'scan-data.yml', ref: 'main',
    inputs: {}, note: 'scan data build after the bhavcopy (screener, matrix, signals)', coverWindowMin: 60 },
  { ist: '21:00', repo: 'zommapunch/zommaedge-ci', workflow: 'scan-data.yml', ref: 'main',
    inputs: {}, note: 'scan data rebuild for a late bhavcopy', coverWindowMin: 60 },
  { ist: '19:15', repo: 'zommapunch/zommaedge-ci', workflow: 'scan-alerts.yml', ref: 'main',
    inputs: { mode: 'once' }, note: 'run the saved scans against tonight snapshot', coverWindowMin: 60 },
  { ist: '21:20', repo: 'zommapunch/zommaedge-ci', workflow: 'scan-alerts.yml', ref: 'main',
    inputs: { mode: 'once' }, note: 'saved scans, second pass after the 21:00 rebuild', coverWindowMin: 30 },
  { ist: '16:20', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'oi-chain post-close dispatch (BSE bhavcopy pass)', coverWindowMin: 60 },
  { ist: '19:20', repo: 'zommapunch/zommaedge-ci', workflow: 'alerts-eod.yml', ref: 'main',
    inputs: {}, note: 'alerts engine in EOD mode over the settled bhavcopy -> shadow-eod-<date>.jsonl on the alerts branch (the file the signals page reads for a completed day)', coverWindowMin: 60 },
  { ist: '19:30', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'oi-chain post-close retry (when BSE refuses the first fetch)', coverWindowMin: 30 },
  { ist: '20:15', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'evening settled pass: the site reads the chain on a 12-hourly cadence (08:00 and 20:00) and the 20:00 read is what the dashboard shows all next morning. 19:30 is the bhavcopy pass; this one is the settled set NSE publishes later (24 Dec: the settled commit landed 20:02:45, written by hand because there was no row here). Moved from 20:00 to 20:15 on 1 Jan: a 20:00:00 start races the settled file own timestamp (BSE_SETTLED_MIN 1200 in oi_fetch.py - BSE does not publish it until 20:00), and on 1 Jan the 16:20 pass (Actions run #37) fetched HTML, raised, and still ended green with a stale SENSEX row - the 20:15 row is the fix, and the 21:05 row is its retry. 20:15 removes the race and also stops the 19:30 success from covering this slot (19:30 + coverWindowMin 30 ends at 20:00). The 21:05 row is this pass retry', coverWindowMin: 30 },
  { ist: '21:05', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-chain.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'oi-chain settled retry, added 1 Jan: the 20:15 pass is the one that must land the settled BSE set for the overnight read, and it had no second attempt. 21:05 and not 21:00 because 21:00 is the primary own boundary (20:15 + 30), and 21:05 is an empty slot - 21:15 already carries deliv-daily, ivcal, straddle and term-daily. coverWindowMin 15 so a healthy 20:15 covers it and this fires only into a failure or a late settled file', coverWindowMin: 15 },
  { ist: '17:20', repo: 'zommapunch/zommaedge-ci', workflow: 'fno-fetch.yml', ref: 'main',
    inputs: {}, coverWindowMin: 60, note: "F&O universe refresh, added 2 Jan: scan/fno.json was a one-off built 24 Dec, and on 31 Dec WOCKPHARMA passed every leg of the Momentum clause and was never evaluated because it was not in the list. 17:20 is after the close, after the 16:20 health read, and before scan-daily builds the sheet from this universe at 21:30, so a name that entered F&O is judged the same evening. coverWindowMin 60: the file only changes when NSE's market-lot file changes, and a run in the last hour has already read it. No cron anywhere - this row is the only starter" },
  { ist: '18:20', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'expiries-fetch.yml',
    inputs: {}, always: true, coverWindowMin: 60, note: 'the F&O expiry lists the terminal Expiry row and the checklist read (term/expiries.json on the term branch). Added 1 Jan with the wrapper run #1 (31 Dec 21:48) already proven by hand. always:true because the list is a calendar, not a session reading - a holiday still has expiries ahead of it and the page says which date its list is for. 18:20 is after the evening bhavcopy and before the 19:20 alerts pass' },
  { ist: '21:15', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'deliv-daily.yml',
    inputs: {}, coverWindowMin: 60, note: 'deliv-daily evening pass (delivery, deals, signals, indicators, scan replay) with the in-job matrix and signals. Moved from 18:00 to 21:15 on 30 Dec: the FO bhavcopy has arrived as late as 20:35 (six sessions: 19:05, 19:22, 19:29, 19:52, 20:35, 20:35), so 18:00 was reading a file that did not exist yet. Part of the 21:15 group with ivcal and term-daily' },
  { ist: '21:25', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'deliv-daily.yml',
    inputs: {}, coverWindowMin: 15, note: 'deliv-daily retry, ten minutes behind the 21:15 primary and twenty minutes ahead of record at 21:45. Moved from 22:00 on 30 Dec: a retry after record reads the series repeats the very mistake the chain move is fixing. coverWindowMin 15 so a healthy primary covers it - at 21:25 the primary run is ten minutes old, either succeeded (recent_success, skipped) or still running (already_running, skipped), so this fires only when the primary failed or a late file arrived' },
  { ist: '18:50', repo: 'zommapunch/zommaedge-ci', workflow: 'cash-daily.yml', ref: 'main',
    inputs: {}, note: 'cash universe daily bars (NSE cash, publish via guard)', coverWindowMin: 60 },
  { ist: '19:40', repo: 'zommapunch/zommaedge-ci', workflow: 'const-daily.yml', ref: 'main',
    inputs: {}, note: 'index constituents -> constituents.json on the const branch', coverWindowMin: 60 },
  { ist: '09:05', repo: 'zommapunch/zommaedge-ci', workflow: 'contrib-live.yml', ref: 'main',
    inputs: {}, note: 'live index contributors: the loop runs 09:05-15:40 and stops itself; GitHub cron missed it on 24 Dec', coverWindowMin: 60 },
  { ist: '11:30', repo: 'zommapunch/zommaedge-ci', workflow: 'contrib-live.yml', ref: 'main',
    inputs: {}, mustReach: '15:40', note: 'contrib-live restart if the 09:05 start was missed (guard skips it while a loop is alive AND that loop can still reach 15:40)', coverWindowMin: 10 },
  { ist: '15:10', repo: 'zommapunch/zommaedge-ci', workflow: 'contrib-live.yml', ref: 'main',
    inputs: {}, mustReach: '15:40', note: 'contrib-live tail: GitHub kills a job 360 min after ITS OWN start, so a 09:05 run dies 15:05 and a 09:29 run dies 15:29 while the script wants 15:40 - do NOT remove this as a duplicate of 11:30, it fires only into an uncovered tail', coverWindowMin: 10 },
  { ist: '09:05', repo: 'zommapunch/zommaedge-ci', workflow: 'term-fast.yml', ref: 'main',
    inputs: {}, mustReach: '15:47', runCapMin: 330, note: 'terminal 1m bars start (loops to 15:47, self-capped at 5h30m); GitHub cron fired neither start on 24 Dec', coverWindowMin: 60 },
  { ist: '11:00', repo: 'zommapunch/zommaedge-ci', workflow: 'term-fast.yml', ref: 'main',
    inputs: {}, mustReach: '15:47', runCapMin: 330, note: 'term-fast second start: the 09:05 loop dies at 14:35 (5h30m) and this one is queued behind it', coverWindowMin: 10 },
  { ist: '12:50', repo: 'zommapunch/zommaedge-ci', workflow: 'term-fast.yml', ref: 'main',
    inputs: {}, mustReach: '15:47', runCapMin: 330, note: 'term-fast third start, in case the first two both died early', coverWindowMin: 10 },
  { ist: '09:15', repo: 'zommapunch/zommaedge-ci', workflow: 'oirec.yml', ref: 'main',
    inputs: { mode: 'loop' }, mustReach: '15:35', runCapMin: 385, note: 'the OI recorder the three pages read (oi.html, oichange.html, optionchart.html all build /d/oirec/oirec/): NIFTY and BANKNIFTY, one pull a minute, one process, one writer, no book step. Replaces the cancelled 15-second job, which spawned a process every 15s, hammered NSE into a 403 from its first pull on 29 Dec (59 pulls, 59 failures) and would have ended green having recorded nothing. 09:15 to 15:35 is 380 minutes, so runCapMin 385 covers it; the loop stops itself outside the window', coverWindowMin: 60 },
  // 31 Dec: the oirec recovery row. Added after run 52896175087 went red at 09:48 having recorded
  // nothing that morning: NSE refused that runner's address with 403 on every pull of both symbols,
  // and the loop did the right thing by stopping rather than ending green with an empty record. An
  // address refusal is cured by a different address, so the fix is a fresh dispatch on a new runner,
  // never a retry inside the same one. Every 5 minutes from 09:20 to 12:40: while the morning loop
  // is alive every tick is an already_running skip, which spends no runner; the first tick after a
  // red run starts a new loop on a new address, and a red recovery run is retried five minutes later.
  // coverWindowMin 5 so a second start cannot follow a run that ended a moment ago. NO mustReach on
  // purpose: with it the guard compares the live run's 360-minute clamp (09:15 + 360 = 15:15) against
  // 15:35, concludes the live loop cannot reach the close, and fires on every tick - forty runs queued
  // behind the live one instead of none. already_running is the whole check this row needs.
  { ist: '09:20', every: 5, until: '12:40', repo: 'zommapunch/zommaedge-ci', workflow: 'oirec.yml', ref: 'main',
    inputs: { mode: 'loop' }, coverWindowMin: 5, note: 'recorder recovery, every 5 minutes 09:20-12:40: fires only when no oirec run is alive, so a red morning run costs one cadence of record instead of the three hours to the 12:55 restart. Each fire is a fresh runner and therefore a fresh address, which is the only cure for the 403 address refusal that took the record down at 09:48 on 31 Dec. No mustReach: see the comment above, it would make this fire while the live loop is healthy' },
  { ist: '12:55', repo: 'zommapunch/zommaedge-ci', workflow: 'oirec.yml', ref: 'main',
    inputs: { mode: 'loop' }, mustReach: '15:35', runCapMin: 385, note: 'recorder restart: fires only if the 09:15 run cannot reach 15:35 (mustReach). It queues behind the live run on the oi-recorder concurrency group rather than cancelling it. The row keeps runCapMin 385 because that is what the loop asks for (09:15 to 15:35 is 380 minutes); the guard now clamps the reach calculation to GitHub own 360-minute ceiling, which is what makes this row fire - on 30 Dec the unclamped 385 claimed a 15:40 reach for a run that died at 15:15:31 and this row was skipped as already_running while the session lost its last twenty minutes', coverWindowMin: 10 },
  { ist: '15:45', repo: 'zommapunch/zommaedge-ci', workflow: 'oirec.yml', ref: 'main',
    inputs: { mode: 'once', require_window: 'true' }, coverWindowMin: 5, note: 'the last stamp of the session, added 30 Dec: scripts/oi_recorder.py permits 09:15-15:45 (LAST_MIN 15:45, the 15:45 pull is the one that catches the 15:44 stamp) but the workflow loop stops itself at 15:35, so the loop can never produce that row however the other two are timed. mode=once is load-bearing: the wrapper skips its own in_window check only when mode is not loop, and a loop dispatch at 15:45 would print "outside the session" and record nothing while reading green. coverWindowMin 5, not 10: the 12:55 restart ends about 15:35, and a ten-minute window would treat that success as covering this slot. NOTE the script gate is inclusive of the 15:45 minute only - a runner start after 15:46 records nothing and still exits 0, so this row wants LAST_MIN at 15:55 to have margin. And do NOT try to buy margin by moving this row to 15:44: the Worker ticks on a five-minute grid, so a row due at 15:44 dispatches on the same 15:45 tick as this one and changes nothing. The only two levers are LAST_MIN in scripts/oi_recorder.py or a 15:40 dispatch, and 15:40 would capture the 15:40 stamp instead of the 15:44 one this row exists for' },
  { ist: '09:05', repo: 'zommapunch/zommaedge-ci', workflow: 'tape.yml', ref: 'main',
    inputs: { mode: 'loop' }, note: 'tick tape recorder start (tape branch). tape.yml has NO cron of its own - the Worker is its only starter, so without this row nothing starts and an empty tape looks like a market that did not trade. The script caps a run at 5h30m and exits at 14:35', coverWindowMin: 60 },
  { ist: '12:50', repo: 'zommapunch/zommaedge-ci', workflow: 'tape.yml', ref: 'main',
    inputs: { mode: 'loop' }, dispatchWhileRunning: true, note: 'tape recorder handover: the 09:05 run exits at 14:35 by its own cap, so this one carries the record to the 15:47 close. It queues behind the first run (concurrency group tape) rather than being cancelled. dispatchWhileRunning:true because the 09:05 run is still alive at 12:50 by design - on 28 Dec the guard skipped this row as already_running, no run was created, and the tape lost 14:38-15:45', coverWindowMin: 10 },
  { ist: '09:10', repo: 'zommapunch/zommaedge-ci', workflow: 'term-intraday.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 190, note: 'terminal 15m/5m bars start (each run loops 190 min); GitHub cron fired neither start on 24 Dec', coverWindowMin: 60 },
  { ist: '11:05', repo: 'zommapunch/zommaedge-ci', workflow: 'term-intraday.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 190, note: 'term-intraday second start: the 09:10 loop stops at 12:20 and this one is queued behind it', coverWindowMin: 10 },
  { ist: '12:55', repo: 'zommapunch/zommaedge-ci', workflow: 'term-intraday.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 190, note: 'term-intraday third start: chains the last run to the 15:45 close', coverWindowMin: 10 },
  { ist: '12:00', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, note: 'job health mid-session: a loop that is alive but has stopped producing (the oi chain froze at 11:29 on 24 Dec with a green run) is caught here while the session can still be saved, not at 16:00', coverWindowMin: 60 },
  { ist: '09:10', repo: 'zommapunch/zommaedge-ci', workflow: 'opt-snap.yml', ref: 'main',
    inputs: { deadline_min: '175' }, mustReach: '15:50', runCapMin: 175, note: 'per-strike option snapshot, morning: loops 175 minutes from 09:10 and stops itself at 12:05. deadline_min is a declared string input with default 175 - the row sends it explicitly so the value cannot drift from the schedule' },
  { ist: '12:05', repo: 'zommapunch/zommaedge-ci', workflow: 'opt-snap.yml', ref: 'main',
    inputs: { deadline_min: '225' }, mustReach: '15:50', runCapMin: 225, note: 'per-strike option snapshot, afternoon: 12:05 + 225 = 15:50, inside the job 260-minute timeout and well inside GitHub 360-minute kill. mustReach matters here: the morning run ends at exactly 12:05, so if it is still alive the cap (09:10 + 175 = 12:05) is short of 15:50 and this row fires into the hand-off instead of being skipped as already_running' },
  { ist: '12:50', repo: 'zommapunch/zommaedge-ci', workflow: 'term-intraday.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 190, coverWindowMin: 10, note: 'afternoon intraday start, the defect fix: on 24 Dec the 15m and 5m series stopped at 12:54 because the loop ends 190 minutes after its own start and nothing restarted it in the afternoon. 12:50 + 190 = 16:00, so this one start carries the close and the settlement prints after it. coverWindowMin is 10, not the default 60: a run that exits early still reports success, and a 60-minute window would treat that success as covering this slot - which is how the afternoon went missing in the first place' },
  { ist: '14:45', repo: 'zommapunch/zommaedge-ci', workflow: 'term-intraday.yml', ref: 'main',
    inputs: {}, coverWindowMin: 5, note: 'safety net, moved from 15:40 on 25 Dec: the loop now clamps its run to min(190 minutes, 15:47 - now), so a 15:40 start had seven minutes and could not finish one cycle - a net that catches nothing. 14:45 leaves 62 minutes, four bars to the close, and is still late enough that a healthy chain has a run in progress by then (the 11:05 start dies at 14:15 and the 12:50 run it hands to is running), so it fires only when the chain is actually dead. No mustReach: a live run reaches past 15:45 and the guard skips this row' },
  { ist: '09:15', repo: 'zommapunch/zommaedge-ci', workflow: 'book-record.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'book recorder session start. It was not in the DUE table at all - the private repo own crons started it, hours late (24 Dec: the 09:15 slot arrived 16:27). book_recorder.py runs LAST_MIN 15:45 with a 184-minute hard stop, so this start dies at 12:19 and the next row carries on', coverWindowMin: 60 },
  { ist: '11:05', repo: 'zommapunch/zommaedge-ci', workflow: 'book-record.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'book recorder restart: the 09:15 run stops at 12:19 by its own cap', coverWindowMin: 10 },
  { ist: '12:55', repo: 'zommapunch/zommaedge-ci', workflow: 'book-record.yml', ref: 'main',
    inputs: {}, mustReach: '15:45', runCapMin: 184, note: 'book recorder tail: chains the last run to the 15:45 close', coverWindowMin: 10 },
  // ---- the nine jobs that were still started by their own GitHub cron (25 Dec) ----
  { ist: '00:00', every: 15, until: '23:45', repo: 'zommapunch/zommaedge-ci', workflow: 'deliv-backfill.yml', ref: 'main',
    inputs: {}, always: true, coverWindowMin: 10, note: 'delivery archive walk, every 15 minutes, EVERY day including weekends and holidays - it reads sessions published days ago, so no session of its own to wait for. always:true is the one flag that bypasses the calendar; the script self-stops at the archive floor, so the cadence costs a few minutes a run, exactly as the */15 cron did' },
  { ist: '08:00', repo: 'zommapunch/zommaedge-ci', workflow: 'fii-daily.yml', ref: 'main',
    inputs: {}, always: true, note: 'FII/DII daily flow, first attempt; always: true since 2 Jan so a weekend start reads Friday\'s figures rather than waiting for Monday.', coverWindowMin: 60 },
  { ist: '10:45', repo: 'zommapunch/zommaedge-ci', workflow: 'fii-daily.yml', ref: 'main',
    inputs: {}, always: true, note: 'FII/DII second attempt when NSE published the day late; always: true since 2 Jan so a weekend start reads Friday\'s figures rather than waiting for Monday.', coverWindowMin: 60 },
  { ist: '09:20', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-alerts.yml', ref: 'main',
    inputs: { mode: 'loop' }, mustReach: '15:45', runCapMin: 360, note: 'oi alerts loop, 09:20 to the close. One alert a side a day to Telegram - silence here is the worst outcome, so this row and the 11:40 row both carry mustReach: a 09:20 start dies at 14:50 by the 360-minute ceiling and the 11:40 row is what covers the last hour', coverWindowMin: 60 },
  { ist: '11:40', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-alerts.yml', ref: 'main',
    inputs: { mode: 'loop' }, mustReach: '15:45', runCapMin: 360, note: 'oi alerts restart: covers a missed 09:20 start, and with mustReach it also takes over the tail the 09:20 run cannot reach', coverWindowMin: 30 },
  { ist: '21:30', repo: 'zommapunch/zommaedge-ci', workflow: 'scan-daily.yml', ref: 'main',
    inputs: {}, note: 'the A4 scan sheet he opens in the evening. Moved 16:00 -> 20:15 on 29 Dec (at 16:00 the bhavcopy is not published and scan_sheet.py refuses), and 20:15 -> 21:30 on 1 Jan: two of the sheet five sections need the F&O bhavcopy, which landed 19:32, 20:35 and 20:58 on the last three sessions, and the OI half needs the matrix deliv-daily builds at 21:15 - so the 20:15 draw shipped three of five on most evenings. The photo now arrives about 21:33 instead of about 20:17: ninety minutes of his evening traded for a complete sheet rather than a partial one, and a change to what he asked for (20:00 was one of his four named times), not a detail. 21:30 and not 21:15 because this row reads what deliv-daily writes there, and not 21:45 because scan-iv reads what this publishes. 21:30 is shared with main-guard (always, cover 60) - a different workflow, so the shared tick is harmless. The job resolves its own slot from the clock, nearest of 04:00/08:00/16:00/20:00, and at 21:30 the nearest is still 20:00, so it draws and sends with no change inside the workflow. The clause log is written here too, so its line now appears about 21:35', coverWindowMin: 30 },
  { ist: '21:40', repo: 'zommapunch/zommaedge-ci', workflow: 'scan-daily.yml', ref: 'main',
    inputs: {}, note: 'scan-daily retry, added 1 Jan with the move to 21:30: that row is the only evening writer of the sheet and of his Telegram send, so a failure there leaves the evening with nothing. Ten minutes behind the primary and five ahead of scan-iv, which reads the lists this publishes at 21:45. coverWindowMin 5, the same shape as the deliv-daily and term-daily retries at 21:25, so a healthy 21:30 covers it and this fires only into a failure or a late F&O file. It shares the 21:40 tick with streaks-daily, a different workflow; the once-per-slot send guard makes it a no-op for Telegram once the first run delivered, so its cost when the primary succeeded is one redraw of identical content', coverWindowMin: 5 },
  { ist: '21:40', repo: 'zommapunch/zommaedge-ci', workflow: 'streaks-daily.yml', ref: 'main',
    inputs: {}, note: 'streak counts, the only pass. Moved 20:30 to 21:40 on 31 Dec: deliv-daily moved 18:00 to 21:15 on 30 Dec and this row stayed behind, reading the series 45 min before it was written. 21:40 and not 21:30 because deliv-daily retries at 21:25 and that finishes about 21:31. The 16:15 first pass is gone: at 16:15 the series is the previous session, so it could only rewrite the file the night before published', coverWindowMin: 30 },
  { ist: '07:00', repo: 'zommapunch/zommaedge-ci', workflow: 'term-daily.yml', ref: 'main',
    inputs: {}, note: 'terminal daily candles + MCX gold/silver from the bhavcopy, pre-open', coverWindowMin: 60 },
  { ist: '21:15', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'term-daily.yml',
    inputs: {}, coverWindowMin: 60, note: 'terminal daily candles + MCX gold/silver from the bhavcopy. Moved from 17:00 to 21:15 on 30 Dec: it exited 3 that day with "the exchange traded but the F&O bhavcopy is missing for 2026-12-30" - it refused to write a hole rather than filling one, which is right, but 17:00 is 125 minutes before its input exists. Exit 3 here means a late file, not a crash. The 21:25 row is this pass retry, ten minutes behind it and twenty ahead of record, so a late file gets a second attempt instead of leaving record and analytics on the previous session' },
  { ist: '21:25', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'term-daily.yml',
    inputs: {}, coverWindowMin: 15, note: 'term-daily retry, added 30 Dec because this job had no second attempt at all: it exited 3 on 30 Dec (the exchange traded but the F&O bhavcopy was missing) and record and analytics would have read the previous session with nothing to fall back on. Ten minutes behind the 21:15 primary and twenty ahead of record; coverWindowMin 15 so a healthy primary covers it and this fires only into a failure or a late file' },
  { ist: '15:35', repo: 'zommapunch/zommaedge-ci', workflow: 'term-topup.yml', ref: 'main',
    inputs: {}, note: 'repair fetch so the 1-minute chart does not end early - ci workflow, like tape and nifty-15s', coverWindowMin: 10 },
  { ist: '15:50', repo: 'zommapunch/zommaedge-ci', workflow: 'term-topup.yml', ref: 'main',
    inputs: {}, note: 'repair fetch, second attempt 15 min later - coverWindowMin is 10 here, because the default 60 would treat the 15:35 success as covering this slot and the retry would never fire', coverWindowMin: 10 },
  { ist: '08:15', repo: 'zommapunch/zommaedge-ci', workflow: 'mf-ownership.yml', ref: 'main',
    inputs: {}, note: 'mutual fund ownership, pre-open pass', coverWindowMin: 60 },
  { ist: '08:00', repo: 'zommapunch/zommaedge-ci', workflow: 'fiidii-push.yml', ref: 'main',
    inputs: {}, note: 'FII/DII line to his Telegram chat, 08:00 IST Mon-Fri. Plain row, so the NSE holiday gate applies and a holiday morning posts nothing. No retry ladder on purpose: the poster refuses outside 07:30-09:30 and writes a skipped receipt instead of posting, so a late fire is harmless rather than wrong, and a second row would only produce more skipped receipts. The workflow has a best-effort cron at the same minute; this row is the real starter', coverWindowMin: 60 },
  { ist: '19:45', repo: 'zommapunch/zommaedge-ci', workflow: 'mf-ownership.yml', ref: 'main',
    inputs: {}, note: 'mutual fund ownership, evening pass after the disclosures land', coverWindowMin: 60 },
  { ist: '19:15', repo: 'zommapunch/zommaedge-ci', workflow: 'mtf-daily.yml', ref: 'main',
    inputs: {}, note: 'MTF nightly, first attempt', coverWindowMin: 20 },
  { ist: '19:45', every: 30, until: '23:45', repo: 'zommapunch/zommaedge-ci', workflow: 'mtf-daily.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'MTF retry ladder, 19:45 to 23:45 every 30 minutes (the cron was 15,45 14-19 UTC)' },
  { ist: '00:15', every: 30, until: '01:15', prevDay: true, repo: 'zommapunch/zommaedge-ci', workflow: 'mtf-daily.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'MTF retry ladder after midnight, 00:15 / 00:45 / 01:15. prevDay:true judges it by the session that ended the evening before, so these fire Tue-Sat (a Friday evening retry lands in the small hours of Saturday) and never on a Sunday or Monday morning' },
  { ist: '01:45', prevDay: true, repo: 'zommapunch/zommaedge-ci', workflow: 'mtf-daily.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'MTF last attempt, judged by the previous session' },
  { ist: '02:00', prevDay: true, repo: 'zommapunch/zommaedge-ci', workflow: 'mtf-daily.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'MTF stop - the last attempt before the night ends' },
  { ist: '21:30', repo: 'zommapunch/zommaedge-ci', workflow: 'main-guard.yml', ref: 'main',
    inputs: {}, always: true, alertOnFailure: true, coverWindowMin: 60, note: 'repo-wipe guard: main-guard.yml runs on push, but a push that deletes the guard file does not run it, and a full-tree wipe is exactly that shape. This row dispatches it once a day and treats a non-204 as an alarm, not a skip - a 404 here means the workflow is missing from main. always:true because a wipe can happen on a Sunday. Costs about 20 seconds a day' },
  { ist: '17:00', dows: [1, 2, 3, 4, 5], repo: 'zommapunch/zommaedge-ci', workflow: 'opt-jpx.yml', ref: 'main',
    inputs: {}, always: true, coverWindowMin: 60, note: 'JPX per-strike option record, 17:00 IST Mon-Fri. always:true because this follows the Tokyo session, not NSE - an NSE holiday is a normal trading day in Japan and the record should still be taken' },
  { ist: '07:00', dows: [2, 3, 4, 5, 6], repo: 'zommapunch/zommaedge-ci', workflow: 'opt-cboe.yml', ref: 'main',
    inputs: {}, always: true, coverWindowMin: 60, note: 'CBOE per-strike option record, 07:00 IST Tue-Sat. The US close is 02:30 IST, so the record is taken the next morning; Tuesday to Saturday is what that means in IST, and dows says it in one row. always:true for the same reason as opt-jpx, plus Saturday is a weekend in the NSE calendar and the Friday US session still needs recording' },
  { ist: '02:45', dows: [6], repo: 'zommapunch/zommaedge-ci', workflow: 'cftc-weekly.yml', ref: 'main',
    inputs: {}, always: true, coverWindowMin: 60, note: 'CFTC weekly open interest for gold and silver. Published Fridays 15:30 ET = 02:00 IST Saturday, so the row sits 45 minutes later, on Saturday only. always:true because it follows the US calendar - a Saturday is a weekend in the NSE calendar and this job is precisely a Saturday job' },
  { ist: '16:10', repo: 'zommapunch/zommaedge-ci', workflow: 'oi-weekly.yml', ref: 'main',
    inputs: {}, note: 'weekly workbook (weeks/ on main, built from the oi branch history). Every weekday, because the workflow rewrites the same week file each evening and the week is complete once the last trading day closes - a Friday-only row would leave Mon-Thu on a GitHub cron that arrives hours late. Its own cron stays as the fallback that fires late rather than never', coverWindowMin: 120 },
  { ist: '20:15', repo: 'zommapunch/zommaedge-ci', workflow: 'flip-history.yml', ref: 'main',
    inputs: {}, note: 'flip history: one session appended to analytics/fliplevels.json and analytics/flipdrift.json from NSE F&O bhavcopy (the derivatives file, not the cash one - it landed 19:52 at its latest of three nights, so 20:15 has margin). The private repo flip-daily.yml is the same job; its cron is retired and the ci copy is the producer', coverWindowMin: 60 },
  { ist: '20:45', repo: 'zommapunch/zommaedge-ci', workflow: 'flip-history.yml', ref: 'main',
    inputs: {}, note: 'flip history backstop: a late F&O bhavcopy would otherwise leave the flip drift block a day stale until the next evening. On a normal night this run finds the session already stored and commits nothing, which is the whole cost', coverWindowMin: 30 },

  { ist: '09:50', dows: [1, 2, 3, 4, 5], repo: 'zommapunch/zommaedge-ci', workflow: 'fund-daily.yml', ref: 'main', inputs: {}, note: 'NSE PE, market cap and MTF into fund.json on main. A session PE file appears at 09:25 the next morning and there is none on a Saturday, so Monday publishes Friday. Plain row on purpose: the calendar gate is judged per day, so a holiday Monday skips itself and Tuesday still fires' },
  // ---- 29 Dec: job-health four-read cadence, and the four keeper-written files now run from ci copies ----
  { ist: '09:20', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, note: 'job health before the open: every expected start of the last session is checked against the run history and Telegram is told what is missing. Moved from 08:35 to 09:20 on 29 Dec so it reads after the pre-open jobs have had a chance to land and before the 09:15 open', coverWindowMin: 60 },
  { ist: '09:30', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'job health, first read of the session: the tape recorder starts at 09:05 and its liveness rule needs 20 minutes of no movement before it can fire, so a 09:20 check cannot judge it yet - 09:30 is the first minute a recorder that never started is caught by its own rule rather than at 12:00. coverWindowMin is 10, not the usual 60, because the 09:20 run would otherwise cover this slot and the row would never fire - the same reason term-topup carries 10. No dispatchWhileRunning: a job-health run takes about 40 seconds, so a run still alive at 09:30 would be a hung run, not a normal overlap', },
  { ist: '16:20', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, note: 'job health after the close, moved from 16:00 on 29 Dec: 16:00 was the same minute as scan-daily, and 16:20 lets the post-close jobs finish so their absence is real rather than just late', coverWindowMin: 60 },
  { ist: '20:35', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, note: 'job health in the evening, added 29 Dec: the last read of the day, after the evening jobs (streaks, deliv, ivcal, straddle, record) have all had their slot, so a silent failure is caught the same night instead of at the next open', coverWindowMin: 60 },
  { ist: '22:05', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, coverWindowMin: 30, note: "job health at 22:05, added 2 Jan: the hourly GitHub cron ('5 * * * *') is removed in the same change, because it drifted - 17:44 and 18:01 on 1 Jan instead of 21:35 - and once these rows exist it is a second starter for the same verdict. 22:05 is 90 minutes past the 20:35 row, so it sits outside that row's 60-minute window and is not suppressed by it; it lands after the 21:45 record and scan-iv pushes, so it judges them; and it is before freshness at 22:30. Cross-workflow overlap is unavoidable and harmless - no minute between 21:00 and 23:59 sits outside every row's window. always stays false: a holiday night is covered by the 22:35 and later rows, which carry always:true" },
  { ist: '22:35', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, always: true, note: 'job health overnight, added 1 Jan: the GitHub cron for this file is not delivering - three scheduled runs on 31 Dec instead of fourteen, the 11:05 one arriving 52 minutes late - so the hourly starter that exists to speak when the Worker is dead was silent from 21:45 to midnight. These five rows close that gap and the keeper runs an independent liveness check at the same minutes, so this is a second opinion rather than the only one. always:true because a holiday night still needs a check; coverWindowMin 10 because a health run takes about 40 seconds, so a run still alive at this slot would be a hung one' },
  { ist: '00:35', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, always: true, note: 'job health overnight, added 1 Jan: the GitHub cron for this file is not delivering - three scheduled runs on 31 Dec instead of fourteen, the 11:05 one arriving 52 minutes late - so the hourly starter that exists to speak when the Worker is dead was silent from 21:45 to midnight. These five rows close that gap and the keeper runs an independent liveness check at the same minutes, so this is a second opinion rather than the only one. always:true because a holiday night still needs a check; coverWindowMin 10 because a health run takes about 40 seconds, so a run still alive at this slot would be a hung one' },
  { ist: '02:35', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, always: true, note: 'job health overnight, added 1 Jan: the GitHub cron for this file is not delivering - three scheduled runs on 31 Dec instead of fourteen, the 11:05 one arriving 52 minutes late - so the hourly starter that exists to speak when the Worker is dead was silent from 21:45 to midnight. These five rows close that gap and the keeper runs an independent liveness check at the same minutes, so this is a second opinion rather than the only one. always:true because a holiday night still needs a check; coverWindowMin 10 because a health run takes about 40 seconds, so a run still alive at this slot would be a hung one' },
  { ist: '04:35', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, always: true, note: 'job health overnight, added 1 Jan: the GitHub cron for this file is not delivering - three scheduled runs on 31 Dec instead of fourteen, the 11:05 one arriving 52 minutes late - so the hourly starter that exists to speak when the Worker is dead was silent from 21:45 to midnight. These five rows close that gap and the keeper runs an independent liveness check at the same minutes, so this is a second opinion rather than the only one. always:true because a holiday night still needs a check; coverWindowMin 10 because a health run takes about 40 seconds, so a run still alive at this slot would be a hung one' },
  { ist: '06:35', repo: 'zommapunch/zommaedge-ci', workflow: 'job-health.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, always: true, note: 'job health overnight, added 1 Jan: the GitHub cron for this file is not delivering - three scheduled runs on 31 Dec instead of fourteen, the 11:05 one arriving 52 minutes late - so the hourly starter that exists to speak when the Worker is dead was silent from 21:45 to midnight. These five rows close that gap and the keeper runs an independent liveness check at the same minutes, so this is a second opinion rather than the only one. always:true because a holiday night still needs a check; coverWindowMin 10 because a health run takes about 40 seconds, so a run still alive at this slot would be a hung one' },
  { ist: '21:45', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'scan-iv.yml',
    inputs: {}, coverWindowMin: 60, note: 'IV scan sheet (the scan lists), moved from 20:35 to 21:45 on 31 Dec so it runs after ivcal at 21:15 and after the FO bhavcopy. It can only fill the IV sections once a calendar exists for today, and until 30 Dec it was reading a calendar built before the bhavcopy. scan-alerts does not read this - it runs saved scans against scan/data.json - so the 21:20 scan-alerts pass is unaffected' },
  { ist: '21:15', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'ivcal.yml',
    inputs: {}, coverWindowMin: 60, note: 'IV calendar build (ivcal/data.json), moved from 19:15 to 21:15 on 30 Dec with deliv-daily and term-daily: it reads the bhavcopy, which has arrived as late as 20:35, and scan-iv reads what this writes. ci copy has no cron - this row is its only starter since the site cron was retired' },
  { ist: '21:15', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'straddle.yml',
    inputs: {}, coverWindowMin: 60, note: 'straddle analytics (analytics/straddle.json), moved from 20:30 to 21:15 on 31 Dec with the rest of the chain: it reads the evening bhavcopy, which has arrived as late as 20:35. ci copy has no cron - this row is its only starter' },
  { ist: '21:45', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'record.yml',
    inputs: {}, coverWindowMin: 60, note: 'book record state (record/state.json), moved from 20:45 to 21:45 on 31 Dec: it takes its session list from the term series, and on 30 Dec it published the 29th while all four of its branch inputs were on the 30th. It now runs after term-daily at 21:15 and behind the 21:25 retries' },

  // ---- 29 Dec: the two monthly Yahoo sweeps for the wide scanner universe ----
  // About 2,800 names an endpoint, so the work is split across two days. Both are
  // Yahoo reads of corporate actions, price history and fundamentals: nothing here
  // depends on a session, so both carry always:true and run on the 1st or 2nd
  // whatever weekday it is. coverWindowMin is 90, not the usual 60, because the job
  // itself has a 55-minute timeout and a 60-minute window would expire while a run
  // that started on time was still working - the state that reads as dead.
  { ist: '09:00', dom: 1, always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'scan-yahoo-splits-ath.yml', ref: 'main',
    inputs: {}, coverWindowMin: 90, note: 'monthly: split and bonus events for every EQ name, then the all-time high for each (splits first, because a high fetched before a split sits on the old share basis). Writes scan/splits.json and scan/ath.json on the private repo main. The workflow has no cron - this row is its only starter' },
  // ---- 30 Dec: the fund-hist sweep split in two, because one 55-minute box could not hold both
  // halves. On 30 Dec the fundamentals took 23 minutes and the history half reached 1,659 of
  // 2,828 names before the box closed, leaving a partial hist.json. Each half now has its own
  // workflow and its own row, sequential rather than parallel so Yahoo sees one sweep at a time.
  // always:true on both, because the 2nd of a month is whatever weekday it is - 2 Jan 2027 is a
  // Saturday, and a weekday-gated row would skip the month entirely.
  { ist: '09:00', dom: 2, always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'scan-yahoo-fund.yml', ref: 'main',
    inputs: {}, coverWindowMin: 60, note: 'monthly, the day after the splits job so the two never contend for Yahoo: fundamentals for every EQ name, writes scan/fund.json on the private repo main. Split out of scan-yahoo-fund-hist.yml on 30 Dec; that job took 23 minutes here. No cron in the workflow - this row is its only starter' },
  { ist: '10:00', dom: 2, always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'scan-yahoo-hist.yml', ref: 'main',
    inputs: {}, coverWindowMin: 90, note: 'monthly, an hour after the fundamentals so the two sweeps never run at once: weekly and monthly bars older than the bhavcopy cache, writes scan/hist.json on the private repo main. Split out of scan-yahoo-fund-hist.yml on 30 Dec because that job had 33 minutes left for this half and needed 55 to 60 - it got 1,659 of 2,828 names. The 90-minute cover window matches the workflow own 90-minute timeout. No cron in the workflow - this row is its only starter' },

  // ---- 29 Dec: option premium refresh, 20:50 Mon-Fri ----
  // The slot comes from when the F&O source actually lands, observed on 29 Dec:
  // 404 at 20:12 and 200 at 20:35, with the deliv branch carrying the session by
  // 20:20. 20:50 is fifteen minutes after the latest of those. It is a measurement,
  // not a guarantee: on a late night the run fails and the next job-health read says so.
  { ist: '20:50', dows: [1, 2, 3, 4, 5], repo: 'zommapunch/zommaedge-ci', workflow: 'option-premium-refresh.yml', ref: 'main',
    inputs: {}, coverWindowMin: 30, note: 'option premium refresh, 20:50 IST Mon-Fri. Dispatch-only workflow with no cron - this row is its only starter. Slot evidence as observed on 29 Dec: the F&O source answered 404 at 20:12 and 200 at 20:35, and the deliv branch had carried 29 Dec by 20:20, so 20:50 is fifteen minutes after the latest observed availability that night' },

  // ---- 30 Dec: freshness.yml and world-feed.yml ----
  // Both landed on ci main tonight, both dispatch-only, neither declares an input.
  // freshness.yml is 3cc58d5 (5,493 B); world-feed.yml is commit 544c0254 (1,274 B).

  // freshness.yml: scripts/freshness_check.py carries 48 rules and, until this workflow, had
  // no runner at all - its rules only happened when somebody remembered to run them. The check
  // walks the pages to find the files and compares each to the session it should carry, so it
  // is a session check: plain rows, and the holiday gate must skip it, because on a day with no
  // session every file would read stale and the message would be about the calendar, not a fault.
  { ist: '07:45', repo: 'zommapunch/zommaedge-ci', workflow: 'freshness.yml', ref: 'main',
    inputs: {}, coverWindowMin: 60, note: 'freshness check before the open: every file the pages read, against the session it should carry. 07:45 is before oi-chain 08:30 refresh and the 08:15 ownership pass, so a stale file is caught before anything builds on it. Dispatch-only workflow with no cron - this row is its only starter. Deduped on the SET of red files, not on the run, so a repeat read is cheap' },
  { ist: '22:30', repo: 'zommapunch/zommaedge-ci', ref: 'main', workflow: 'freshness.yml',
    inputs: {}, coverWindowMin: 60, note: 'freshness check, the evening read at 22:30: behind the 21:15 group and behind the 22:00 deliv retry, so it judges a finished evening rather than an unfinished one. A check that runs ahead of its producers reports failures that are really not yet' },

  // world-feed.yml: the world index board, world.json on the world branch of the site repo,
  // which every page's world strip reads. It ran on an agent five-minute wake, and that wake
  // slips: on 30 Dec the commits are 5m45s to 6m apart with holes of 11, 14 and 19 minutes
  // (08:06 -> 08:18, 09:39 -> 09:53, 10:14 -> 10:34). A strip that is current only when an
  // agent is awake is the one file on the site that fails without looking broken.
  //
  // always:true, and this is the row that most needs it - the world trades when NSE does not.
  // Without it the plain-row gate stops the feed every weekend and every NSE holiday, which is
  // most of the calendar, and the strip would freeze exactly when the US and European sessions
  // are the only ones moving.
  //
  // Three rows because one row carries one cadence: 5 minutes from 07:00 to 22:55, then 15
  // minutes from 23:00 to 06:45. That is 224 dispatches a day against 288 flat - the saving is
  // smaller than it sounds because the 5-minute band is 16 of the 24 hours.
  //
  // coverWindowMin 1, not 60 and not 5: the guard skips on a success younger than the window,
  // and at a five-minute cadence a 60-minute window would let the 07:00 run cover 07:05 through
  // 08:00 and the row would fire four times a day instead of sixty. 1 still stops a duplicate
  // dispatch of the same slot.
  //
  // No dispatchWhileRunning. A healthy run publishes in about a minute (the wake's commits land
  // 45-60 s after its start), so nothing overlaps at this cadence. If a run ever hangs, the guard
  // skips one slot and the workflow's own timeout-minutes: 5 kills it, so the stall is bounded at
  // five minutes. Forcing the dispatch instead would cancel a live run mid-commit, and if runs
  // ever ran longer than the cadence it would cancel every one of them before any could publish -
  // a feed that looks busy at every tick and never writes.
  { ist: '07:00', every: 5, until: '22:55', always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'world-feed.yml', ref: 'main',
    inputs: {}, coverWindowMin: 1, note: 'world index board, 5 minutes from 07:00 to 22:55 (European open through the Indian evening). Dispatch-only workflow - this row is its only starter, and its concurrency group is cancel-in-progress so a newer read supersedes an older one' },
  { ist: '23:00', every: 15, until: '23:45', always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'world-feed.yml', ref: 'main',
    inputs: {}, coverWindowMin: 1, note: 'world board, 15 minutes from 23:00 to 23:45: the US session is still open but no Indian reader is watching, so a quarter-hour read is enough' },
  { ist: '00:00', every: 15, until: '06:45', always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'world-feed.yml', ref: 'main',
    inputs: {}, coverWindowMin: 1, note: 'world board overnight, 15 minutes from 00:00 to 06:45. The US close is 02:30 IST, so the closing print is picked up by the 02:45 read - fifteen minutes late, by design, and back to five minutes at 07:00' },

  // pages-limits.yml: the two Cloudflare Pages limits, read from the repository, alarmed on
  // Telegram. On 30 Dec a 35.4 MB scan/hist.json landed on main at 11:34 and every deploy
  // after it failed at the 25 MiB per-file limit for thirty-five minutes while the site kept
  // serving the previous build - nothing said anything, because a failed Cloudflare build
  // writes to a log nobody opens. This job names the file, its size and the limit.
  // It cannot stop the build (Pages builds on the push); it is the alarm, and the refusal
  // belongs at the producer.
  // always:true - a bad file can land on any day, and the checks that would catch it at the
  // producer are not all session jobs.
  // coverWindowMin 10, not 60: at a fifteen-minute cadence a 60-minute window would treat
  // 31 Dec: GIFT Nifty, moved from the private repo where its own cron had not fired since 28 Dec
  // (Actions blocked on a payment failure). gift.json is the overnight print that sets the opening
  // gap and the freshness check had been reporting it red since then, which reads as a broken feed
  // and was really a workflow that could not start. 05:30 to 15:45 IST on weekdays: GIFT trades
  // 06:30-15:40 and again from 16:35, and each start publishes for 13 minutes at one point every
  // two minutes, so a dropped start costs one slot rather than the morning. Plain row, so the NSE
  // holiday gate applies: on a holiday there is no open for the print to set.
  { ist: '05:30', every: 15, until: '15:45', dows: [1, 2, 3, 4, 5], repo: 'zommapunch/zommaedge-ci', workflow: 'gift-nifty.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'GIFT Nifty print, gift.json and gift-hist.json on the gift branch, 05:30-15:45 IST every 15 minutes on weekdays. Migrated from the private repo on 31 Dec; each run publishes for 13 minutes so a missed slot costs 15 minutes of prints, not the morning' },

  // 31 Dec: review-archive, moved from the private repo for the same reason as gift-nifty. Its two
  // crons (22:45 and 06:15) lived there and had not fired since 28 Dec, so scans/review-archive.json
  // had stopped growing and the only record of what the screener showed on a given day was the git
  // history of a file that is rewritten in place. Both starts are idempotent, so a missed one costs
  // nothing but the next run. The 06:15 row is a prevDay row: it archives the session that ended the
  // evening before, so it is due only when the previous day was a trading day.
  { ist: '22:45', repo: 'zommapunch/zommaedge-ci', workflow: 'review-archive.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'review archive, 22:45 IST on weekdays: copies the published scan lists into scans/review-archive.json, after the evening sheet and the IV/OI blocks have settled. Migrated from the private repo on 31 Dec' },
  { ist: '06:15', prevDay: true, repo: 'zommapunch/zommaedge-ci', workflow: 'review-archive.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'review archive, 06:15 IST: catches a list rebuilt overnight, and archives the session that ended the evening before, which is what prevDay means here. Idempotent - a session already archived with content is left untouched' },

  // 31 Dec: search-index, the third and last of the workflows whose only starter was a cron in the
  // blocked private repo. 01:50 IST was its cron (20:20 UTC); the Worker ticks on a five-minute
  // grid and 01:50 is on it. Plain row, so a weekend night is skipped: nothing gains a heading then.
  { ist: '01:50', repo: 'zommapunch/zommaedge-ci', workflow: 'search-index.yml', ref: 'main',
    inputs: {}, coverWindowMin: 30, note: 'search index rebuild, 01:50 IST nightly: regenerates search-index.json from the pages and commits it only when it changed. Migrated from the private repo on 31 Dec; the index had been the 28 Dec build since the block' },

  // one success as covering three later slots.
  { ist: '07:00', every: 15, until: '23:45', always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'pages-limits.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'Pages limits, every 15 minutes through the day: any file over 25 MiB in the branches the build bakes, the file count against 20,000, and the 19,500 shelf. Reads the branch heads in one call and walks the trees only when one moved, so a quiet tick costs a request and 0.3 s. Dispatch-only workflow - this row is its only starter' },
  { ist: '00:00', every: 30, until: '06:45', always: true, repo: 'zommapunch/zommaedge-ci', workflow: 'pages-limits.yml', ref: 'main',
    inputs: {}, coverWindowMin: 10, note: 'Pages limits overnight, every 30 minutes: the evening jobs write the large files (bhavcopy derivatives, deliv, streaks) between 18:00 and 21:45, and a file that lands after the last 23:45 read would otherwise sit until 07:00' },

  { ist: '07:20', every: 60, until: '23:20', repo: 'zommapunch/zommaedge-ci', workflow: 'asset-version-guard.yml', ref: 'main',
    inputs: {}, coverWindowMin: 30, note: 'asset version guard backstop, hourly at :20. The first version of this row said :17 and never fired once: the Worker cron is */5, so for an every-row (c.minutes - due) % every can only be 0 on the 5-minute grid, and :17 is off it. Moved to :20, which is still off the hour. The cron that was meant to do this has never fired in this account: zero schedule runs at the 10:17Z and 11:17Z slots on 31 Dec, so the row is the only guaranteed start. The workflow also runs on every push to ci main, which is why this is a backstop and not the sole start - coverWindowMin 30 so a push-triggered success inside the last half hour covers it. It compares the SITE repo newest commit against its parent, so a quiet ci hour is exactly when it is needed. 07:17 rather than 00:17 because a stale renderer found at 07:17 still leaves two hours before the 09:15 open, and overnight a stale page costs nothing' },

];

function istClock(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  // dom is the IST day of the month: the monthly rows need it and nothing else does.
  // day is the full IST date, which slotFromTick rows need to name the slot they were due for.
  const day = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  return { cur: hh + ':' + mm, minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay(), dom: d.getUTCDate(), day };
}

// The trading calendar: one public file in the ci repo, CM-segment holidays with the
// source it was read from. A session row must not fire on a day the exchange is shut -
// it would fetch nothing and, worse, look like a working day to anything reading the
// runs. If the file cannot be read, dispatch anyway and say so: a missing calendar must
// never stop the market-day jobs, it may only fail to stop a holiday.
const HOLIDAYS_URL = "https://raw.githubusercontent.com/zommapunch/zommaedge-ci/main/holidays.json";
let holidayCache = null;   // { day: 'YYYY-MM-DD', fetchedAt: ms, ok: bool }

async function isTradingHoliday(day) {
  const now = Date.now();
  if (holidayCache && holidayCache.day === day && now - holidayCache.fetchedAt < 6 * 3600 * 1000) {
    return holidayCache;
  }
  try {
    const res = await fetch(HOLIDAYS_URL, { headers: { 'User-Agent': 'zommaedge-dispatcher' } });
    if (!res.ok) throw new Error('holidays_' + res.status);
    const doc = await res.json();
    const list = (doc.holidays || []).map((h) => (typeof h === 'string' ? h : h.date));
    // valid_through is load-bearing. A calendar that quietly runs out does not fail
    // loudly: every date stops matching, every holiday looks like a trading day, and
    // the check keeps reporting success while doing nothing. Say so on every wake.
    const validThrough = doc.valid_through || null;
    holidayCache = { day, fetchedAt: now, ok: true, isHoliday: list.indexOf(day) >= 0,
      source: doc.source || '', validThrough, expired: Boolean(validThrough && day > validThrough) };
    return holidayCache;
  } catch (e) {
    holidayCache = { day, fetchedAt: now, ok: false, isHoliday: false, error: String(e).slice(0, 120) };
    return holidayCache;
  }
}

// The commodity calendar: a second file, per session, because MCX closes one session and
// trades the other on most of its holidays, and because a muhurat session falls on a Sunday.
// A single closed-list cannot express either.
const MCX_HOLIDAYS_URL = "https://raw.githubusercontent.com/zommapunch/zommaedge-ci/main/holidays-mcx.json";
let mcxCache = null;   // { day, fetchedAt, ok, doc, expired, validThrough, source, error }

async function mcxCalendar(day) {
  const now = Date.now();
  if (mcxCache && mcxCache.day === day && now - mcxCache.fetchedAt < 6 * 3600 * 1000) {
    return mcxCache;
  }
  try {
    const res = await fetch(MCX_HOLIDAYS_URL, { headers: { 'User-Agent': 'zommaedge-dispatcher' } });
    if (!res.ok) throw new Error('holidays_mcx_' + res.status);
    const doc = await res.json();
    const validThrough = doc.valid_through || null;
    mcxCache = { day, fetchedAt: now, ok: true, doc, source: doc.source || '',
      validThrough, expired: Boolean(validThrough && day > validThrough) };
    return mcxCache;
  } catch (e) {
    mcxCache = { day, fetchedAt: now, ok: false, error: String(e).slice(0, 120) };
    return mcxCache;
  }
}

// Morning is 09:00-17:00, evening 17:00-23:55. A special session (muhurat) overrides both
// the holiday entry and the weekend, which is why it is checked first.
function sessionState(doc, day, hhmm, weekend) {
  const sp = (doc.special_sessions || []).find((x) => x.date === day && hhmm >= x.from && hhmm <= x.to);
  if (sp) return { open: true, special: sp.name || 'special session' };
  const e = (doc.closed || []).find((x) => x.date === day);
  const morning = hhmm < '17:00';
  if (!e) return { open: !weekend, session: morning ? 'morning' : 'evening', name: weekend ? 'weekend' : '' };
  const open = morning ? e.morning_open !== false : e.evening_open !== false;
  return { open, session: morning ? 'morning' : 'evening', name: e.name || '' };
}

// Does this row fire on this tick, for its own calendar?
function rowVerdict(row, ymd, c, cal, dowOverride) {
  // dowOverride exists for the rows that fire after midnight: a Friday-evening retry lands
  // in the small hours of Saturday, and it must be judged by Friday's session, not Saturday's.
  const dow = dowOverride === undefined ? c.dow : dowOverride;
  const weekend = dow === 0 || dow === 6;
  if (!cal || !cal.ok) return { fire: true, why: 'calendar_unavailable_fail_open' };
  if ((row.calendar || 'nse') === 'mcx') {
    // The session is judged at the time the row FIRES, not at the row's first slot:
    // an every-15 row is due many times a day and its `ist` is only the first one.
    const st = sessionState(cal.doc || {}, ymd, c.cur, weekend);
    if (st.special) return { fire: true, why: 'special_session:' + st.special };
    if (!st.open) return { fire: false, why: st.session + '_closed' + (st.name ? ':' + st.name : '') };
    return { fire: true, why: weekend ? 'weekend_open' : 'session_open' };
  }
  if (weekend) return { fire: false, why: 'weekend' };
  if (cal.isHoliday) return { fire: false, why: 'holiday' };
  return { fire: true, why: 'trading_day' };
}

// Is the row due on this tick, by time alone? The calendar decides whether it may fire.
function rowIsDue(row, c) {
  const [dh, dm] = row.ist.split(':').map(Number);
  const due = dh * 60 + dm;
  if (row.dow !== undefined && row.dow !== c.dow) return false;
  if (row.every) {
    const [uh, um] = String(row.until || row.ist).split(':').map(Number);
    return c.minutes >= due && c.minutes <= uh * 60 + um && (c.minutes - due) % row.every === 0;
  }
  return c.minutes >= due && c.minutes < due + 5;
}

// Today's IST wall-clock time as an epoch, for comparing against a run's cap.
function istEpochToday(hhmm) {
  const d = new Date(Date.now() + IST_OFFSET_MS);
  const [h, m] = String(hhmm).split(':').map(Number);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m) - IST_OFFSET_MS;
}

async function dispatch(env, row) {
  const url = `https://api.github.com/repos/${row.repo}/actions/workflows/${row.workflow}/dispatches`;
  const payload = { ref: row.ref };
  if (row.inputs && Object.keys(row.inputs).length) payload.inputs = row.inputs;
  // One retry, and only for the two statuses that mean GitHub refused the call rather than
  // the workflow refusing the inputs: 403 and 429, a secondary rate limit or a cold token.
  // On 31 Dec the 21:15 tick put seven dispatches into eight seconds and deliv-daily's row
  // left no run at all; a pause and a second try is the difference between a lost slot and
  // a slot ten seconds late. Nothing else is retried, so a success costs exactly one call.
  const attempts = [];
  let status = 0, ms = 0, body = '';
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now();
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.GH_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'zommaedge-dispatcher',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    status = res.status; ms = Date.now() - t0; body = text.slice(0, 300);
    attempts.push({ status: status, ms: ms });
    if (status !== 403 && status !== 429) break;
    if (i === 0) await new Promise((r) => setTimeout(r, 2000));
  }
  return { status: status, ms: ms, body: body, attempts: attempts };
}

// Before dispatching, look at the workflow's last few runs. Skip when one is already
// queued or running, or when a success landed in the last hour - that is what stops a
// Worker row and the workflow's own fallback cron from fetching NSE twice in one minute.
// The alarm path for a row that exists to prove another workflow exists. A dispatch that
// 404s means the workflow file is gone from main - which is exactly what a full-tree wipe
// looks like - and a silent skip would be the one failure nobody hears about.
const TELEGRAM_CHAT_ID = '7869346507';   // his DM with the bot. Not a secret.

async function telegramAlert(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN) return { sent: false, why: 'no_token_binding' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
    });
    const body = await res.text();
    let ok = false;
    try { ok = JSON.parse(body).ok === true; } catch (e) { ok = false; }
    // The response body never echoes the token; a 401 says "Unauthorized" and nothing more.
    return { sent: ok, status: res.status, body: body.slice(0, 200) };
  } catch (e) {
    return { sent: false, why: String(e).slice(0, 120) };
  }
}

// Without a bot token the alarm still has to land somewhere the user can see it, and it
// has to land in a repo that a wipe of the other one cannot take with it. So: an issue in
// the public runner repo, opened once per title and commented on after that.
async function guardIssue(env, title, text) {
  if (!env.GH_TOKEN) return { opened: false, why: 'no_token' };
  const repo = 'zommapunch/zommaedge-ci';
  const headers = {
    'Authorization': `Bearer ${env.GH_TOKEN}`,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'zommaedge-dispatcher',
  };
  try {
    const q = await fetch(`https://api.github.com/search/issues?q=${encodeURIComponent(`repo:${repo} is:issue is:open in:title "${title}"`)}`, { headers });
    if (q.ok) {
      const found = await q.json();
      const hit = (found.items || [])[0];
      if (hit) {
        const c = await fetch(`https://api.github.com/repos/${repo}/issues/${hit.number}/comments`, {
          method: 'POST', headers, body: JSON.stringify({ body: text }),
        });
        return { opened: false, commented: c.status === 201, issue: hit.number };
      }
    }
    const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: 'POST', headers, body: JSON.stringify({ title, body: text }),
    });
    const j = await res.json();
    return { opened: res.status === 201, status: res.status, issue: j.number, why: j.message };
  } catch (e) {
    return { opened: false, why: String(e).slice(0, 120) };
  }
}

// Does a success that is ageMin minutes old cover a row whose window is windowMin?
//
// <= and not <: the window says how old a success may be and still count, so a success at
// exactly windowMin counts. With <, a retry row whose primary succeeded exactly one window
// earlier ALWAYS fires - flip-history's 20:45 row against its 20:15 primary on 31 Dec, window
// 30, age exactly 30. Widening the window to 31 would read as 30 and behave as 31, which is
// the same lie in a different place; the comparison is what was wrong.
function recentSuccessCovers(ageMin, windowMin) {
  return ageMin <= windowMin;
}

async function alreadyCovered(env, row) {
  const windowMin = row.coverWindowMin || 60;
  const url = `https://api.github.com/repos/${row.repo}/actions/workflows/${row.workflow}/runs?per_page=3`;
  const res = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${env.GH_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'zommaedge-dispatcher',
    },
  });
  if (!res.ok) return { skip: false, why: `lookup_${res.status}`, window_min: windowMin };
  const data = await res.json();
  const now = Date.now();
  for (const run of (data.workflow_runs || [])) {
    const ageMin = Math.round((now - Date.parse(run.created_at)) / 60000);
    const seen = { run: run.run_number, status: run.status, conclusion: run.conclusion, age_min: ageMin, window_min: windowMin };
    // A live run only covers a row if it can still reach the end of that row's session.
    // GitHub kills any job at 360 minutes from its OWN start, so a late start moves the
    // cap later and an early start moves it earlier. A run whose cap lands before the
    // row's mustReach is not covering the tail: dispatch anyway. The workflow's
    // concurrency group queues the new run behind it, so it starts the moment the old
    // one dies - which is exactly the gap being covered.
    if (run.status === 'in_progress' && row.mustReach) {
      const startedMs = Date.parse(run.run_started_at || run.created_at);
      // A run ends at whichever comes first: GitHub's 360-minute cap, or the loop's own
      // self-imposed deadline (row.runCapMin). Both are measured from this run's start.
      // The platform's ceiling is the shorter of the two: GitHub kills any job 360 minutes
      // after its own start, whatever a row's runCapMin claims. Clamping here rather than
      // editing the rows means a row that names an impossible cap cannot produce an
      // impossible answer. On 30 Dec the oirec rows carried 385, this guard computed a
      // 15:40 reach for a run that had died at 15:15:31, and the 12:55 restart - the row
      // that exists to cover exactly that tail - was skipped as already_running.
      const capMs = startedMs + Math.min(row.runCapMin || 360, 360) * 60000;
      if (capMs < istEpochToday(row.mustReach)) {
        return Object.assign({ skip: false, why: 'live_run_cannot_reach_end', cap_ist: istClock(capMs).cur, need_ist: row.mustReach }, seen);
      }
    }
    if (run.status === 'queued' || run.status === 'in_progress') {
      // Some rows exist to hand over to a run that is already going: a recorder that caps
      // itself at 5h30m cannot reach the close from a morning start, so its 12:50 row must
      // dispatch while the morning run is still alive. The workflow's concurrency group
      // queues the new run behind it (cancel-in-progress false), so it starts the moment the
      // old one dies - which is exactly the gap being covered. Opt-in per row.
      if (row.dispatchWhileRunning) return Object.assign({ skip: false, why: 'row_dispatches_while_running' }, seen);
      return Object.assign({ skip: true, why: 'already_running' }, seen);
    }
    if (run.conclusion === 'success' && recentSuccessCovers(ageMin, windowMin)) return Object.assign({ skip: true, why: 'recent_success' }, seen);
  }
  return { skip: false, why: 'nothing_recent', window_min: windowMin };
}

// One row, one dispatch. Shared by the normal cadence and by the special-session open,
// so the two paths cannot drift apart.
async function fireRow(env, row, c) {
  if (!env.GH_TOKEN) {
    console.log(JSON.stringify({ event: 'dispatch_skipped_no_token', due: row.ist, fired_ist: c.cur, workflow: row.workflow }));
    return;
  }
  try {
    const gate = await alreadyCovered(env, row);
    if (gate.skip) {
      console.log(JSON.stringify({ event: 'dispatch_skipped_covered', due: row.ist, fired_ist: c.cur, repo: row.repo, workflow: row.workflow, why: gate.why, saw_run: gate.run, saw_status: gate.status, saw_conclusion: gate.conclusion, saw_age_min: gate.age_min, window_min: gate.window_min }));
      return;
    }
    // A row whose workflow needs the intended slot cannot carry it as a static input: an
    // every-15 row fires at a different minute each time. slotFromTick sends the tick's own
    // IST time as YYYY-MM-DDTHH:MM, which is the slot the row was scheduled for. mcx-quote.yml
    // requires it for live runs since 30 Dec - without it every run from 16:15 IST that day
    // failed "live runs require the intended slot input", 32 in a row, and the page showed a
    // 16:00 price through the whole evening session.
    const sendRow = row.slotFromTick
      ? Object.assign({}, row, { inputs: Object.assign({}, row.inputs, { slot: c.day + 'T' + c.cur }) })
      : row;
    const r = await dispatch(env, sendRow);
    console.log(JSON.stringify({ event: 'dispatch', due: row.ist, fired_ist: c.cur, repo: row.repo, workflow: row.workflow, slot: sendRow.slotFromTick ? sendRow.inputs.slot : undefined, ...r }));
    if (row.alertOnFailure && r.status !== 204) {
      const line = `zommaedge: ${row.workflow} on ${row.repo} did not dispatch at ${c.cur} IST - GitHub answered ${r.status}.`
        + (r.status === 404
          ? ' 404 means the workflow file is not on main: treat it as a missing or wiped repo, not a late job.'
          : ' The dispatcher could not start it.');
      // The token lives as a repository secret in the ci repo, and a Worker cannot read one.
      // So the path is: send it directly if a binding ever exists, otherwise hand the line to
      // guard-alarm.yml in the ci repo, which holds the same TELEGRAM_TOKEN the other alarms
      // use. That repo is deliberately not the one being guarded.
      const t = await telegramAlert(env, line);
      let relay = null;
      let g = null;
      if (!t.sent) {
        relay = await dispatch(env, { repo: 'zommapunch/zommaedge-ci', workflow: 'guard-alarm.yml', ref: 'main', inputs: { text: line } });
        console.log(JSON.stringify({ event: 'alert_relay', row: row.workflow, status: relay.status }));
        if (relay.status !== 204) g = await guardIssue(env, `dispatcher: ${row.workflow} dispatch failed (${r.status})`, line + `\n\nTelegram: ${JSON.stringify(t)} relay: ${JSON.stringify(relay)}`);
      }
      console.log(JSON.stringify({ event: 'alert', row: row.workflow, dispatch_status: r.status, telegram: t, relay, issue: g }));
    }
    // A dispatch that did not land is the failure nobody hears: the run list shows nothing,
    // and a row without alertOnFailure raises nothing at all. On 31 Dec that cost a day of
    // not knowing whether deliv-daily's 21:15 row was skipped or refused. So: a receipt
    // written where an agent can read it without a dashboard sign-in, and one line out.
    if (r.status !== 204) {
      console.log(JSON.stringify({ event: 'dispatch_failed', due: row.ist, fired_ist: c.cur, repo: row.repo, workflow: row.workflow, status: r.status, attempts: r.attempts, body: r.body }));
      try {
        const rec = await guardIssue(env, 'dispatcher: dispatch receipts',
          '**' + row.workflow + '** on ' + row.repo + ' did not dispatch.\n\n'
          + '- due ' + row.ist + ' IST, tick ' + c.cur + ' IST (' + c.day + ')\n'
          + '- GitHub answered ' + r.status + ' after ' + r.attempts.length + ' attempt(s): ' + JSON.stringify(r.attempts) + '\n'
          + '- body: `' + String(r.body || '').slice(0, 200).replace(/`/g, "'") + '`');
        console.log(JSON.stringify({ event: 'dispatch_receipt', row: row.workflow, status: r.status, receipt: rec }));
      } catch (e) {
        console.log(JSON.stringify({ event: 'dispatch_receipt_failed', row: row.workflow, error: String(e).slice(0, 160) }));
      }
      // 422 is the workflow refusing its inputs - a static config error that job_health
      // already reports as a missing start, and one that would repeat at every tick the row
      // is due. It gets the receipt, not a phone line. Everything else gets one line.
      if (r.status !== 422 && !row.alertOnFailure) {
        const line = 'zommaedge: ' + row.workflow + ' did not dispatch at ' + c.cur + ' IST - GitHub answered ' + r.status + '. Being handled.';
        const t = await telegramAlert(env, line);
        console.log(JSON.stringify({ event: 'dispatch_alarm', row: row.workflow, status: r.status, telegram: t }));
      }
    }
    if (r.status === 422) {
      console.log(JSON.stringify({ event: 'dispatch_rejected', due: row.ist, fired_ist: c.cur, repo: row.repo, workflow: row.workflow, why: 'workflow disabled or inputs rejected', status: r.status, body: r.body }));
    }
  } catch (e) {
    console.log(JSON.stringify({ event: 'dispatch_error', due: row.ist, fired_ist: c.cur, error: String(e).slice(0, 200) }));
  }
}

export default {
  async scheduled(controller, env, ctx) {
    const at = controller.scheduledTime;
    const c = istClock(at);
    console.log(JSON.stringify({ event: 'cron_fire', scheduled_utc: new Date(at).toISOString(), scheduled_ist: c.cur, dow: c.dow }));
    // The weekend guard is no longer global: a muhurat session falls on a Sunday, so each
    // row asks its own calendar instead. One calendar read per calendar per tick.
    const d = new Date(at + IST_OFFSET_MS);
    const ymd = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
    const dueRows = DUE.filter((row) => rowIsDue(row, c));

    // A special session (muhurat) is its own event, not a row: the normal cadence does not
    // apply to it, and its open is rarely on a 15-minute slot. So dispatch when the window
    // OPENS - once, in the first tick of it - instead of waiting for the next row.
    const mcxRows = DUE.filter((row) => row.calendar === 'mcx');
    let specialOpen = null;
    if (mcxRows.length) {
      const mcal = await mcxCalendar(ymd);
      if (!mcal.ok) {
        console.log(JSON.stringify({ event: 'holiday_check_unavailable', calendar: 'mcx', at: c.cur, error: mcal.error }));
      } else if (mcal.expired) {
        console.log(JSON.stringify({ event: 'holiday_calendar_expired', calendar: 'mcx', at: c.cur, day: ymd, valid_through: mcal.validThrough, source: mcal.source, why: 'the holiday list has run out - refresh it, every date now reads as a trading day' }));
      } else {
        specialOpen = (mcal.doc.special_sessions || []).find((x) => x.date === ymd
          && c.cur >= x.from && c.minutes < (Number(x.from.split(':')[0]) * 60 + Number(x.from.split(':')[1])) + 5);
      }
    }

    if (dueRows.length === 0 && !specialOpen) return;
    const cals = {};
    if (specialOpen) {
      const seen = new Set();
      for (const row of mcxRows) {
        if (seen.has(row.workflow)) continue;
        seen.add(row.workflow);
        console.log(JSON.stringify({ event: 'special_session_open', at: c.cur, day: ymd, session: specialOpen.name || 'special', from: specialOpen.from, to: specialOpen.to, workflow: row.workflow }));
        await fireRow(env, row, c);
      }
    }
    for (const id of new Set(dueRows.map((row) => row.calendar || 'nse'))) {
      cals[id] = id === 'mcx' ? await mcxCalendar(ymd) : await isTradingHoliday(ymd);
      const cal = cals[id];
      if (!cal.ok) {
        console.log(JSON.stringify({ event: 'holiday_check_unavailable', calendar: id, at: c.cur, error: cal.error }));
      } else if (cal.expired) {
        // Fire anyway (fail-open) but never silently: past valid_through the list matches
        // nothing, so "no holiday today" is not a finding, it is an expired file.
        console.log(JSON.stringify({ event: 'holiday_calendar_expired', calendar: id, at: c.cur, day: ymd, valid_through: cal.validThrough, source: cal.source, why: 'the holiday list has run out - refresh it, every date now reads as a trading day' }));
      }
    }
    // The previous IST day, for the rows that fire after midnight and belong to the
    // session that ended the evening before.
    const pd = new Date(at + IST_OFFSET_MS - 86400000);
    const pymd = pd.getUTCFullYear() + '-' + String(pd.getUTCMonth() + 1).padStart(2, '0') + '-' + String(pd.getUTCDate()).padStart(2, '0');
    const calsPrev = {};
    for (const row of DUE) {
      const [dh, dm] = row.ist.split(':').map(Number);
      const due = dh * 60 + dm;
      // A row with no dow fires on every weekday (the weekend guard above already ran).
      // A row with dow fires only on that IST weekday: 1 = Monday.
      if (row.dow !== undefined && row.dow !== c.dow) {
        continue;
      }
      // dows: the same thing for a row that runs on several weekdays and not the others.
      // opt-cboe follows the US close, so its session lands Tue-Sat and a single dow cannot
      // say that. 0 = Sunday, 6 = Saturday, same numbering as dow.
      if (row.dows && !row.dows.includes(c.dow)) {
        continue;
      }
      // dom: day of month in IST, for a row that runs once a month - 1 is the 1st.
      // Pair it with always: true. Without that, a 1st that lands on a Saturday is
      // dropped by the weekend guard above, and a monthly job that misses its only
      // slot waits a month for the next one.
      if (row.dom !== undefined && row.dom !== c.dom) {
        continue;
      }
      // A row may repeat: { ist: '09:00', every: 15, until: '23:55' } fires on every
      // 15-minute multiple from 09:00 to 23:15 inclusive. Plain rows fire once in
      // the 5-minute tick after their time.
      let isDue;
      if (row.every) {
        const [uh, um] = String(row.until || row.ist).split(':').map(Number);
        const untilMin = uh * 60 + um;
        isDue = c.minutes >= due && c.minutes <= untilMin && (c.minutes - due) % row.every === 0;
      } else {
        isDue = c.minutes >= due && c.minutes < due + 5;
      }
      if (isDue) {
        let verdict;
        if (row.always) {
          // Not tied to a session at all: the deliv archive walk reads files that were
          // published days ago and must run on weekends and holidays too. Opt-in per row.
          verdict = { fire: true, why: 'always' };
        } else if (row.prevDay) {
          const id = row.calendar || 'nse';
          if (!calsPrev[id]) calsPrev[id] = await isTradingHoliday(pymd);
          const pcal = calsPrev[id];
          if (!pcal.ok) {
            console.log(JSON.stringify({ event: 'holiday_check_unavailable', calendar: id, at: c.cur, day: pymd, error: pcal.error }));
          } else if (pcal.expired) {
            console.log(JSON.stringify({ event: 'holiday_calendar_expired', calendar: id, at: c.cur, day: pymd, valid_through: pcal.validThrough, source: pcal.source, why: 'the holiday list has run out - refresh it, every date now reads as a trading day' }));
          }
          verdict = rowVerdict(row, pymd, c, pcal, (c.dow + 6) % 7);
        } else {
          const cal = cals[row.calendar || 'nse'];
          verdict = rowVerdict(row, ymd, c, cal);
        }
        if (!verdict.fire) {
          console.log(JSON.stringify({ event: 'skip_calendar', due: row.ist, fired_ist: c.cur, workflow: row.workflow, calendar: row.calendar || 'nse', why: verdict.why }));
          continue;
        }
        await fireRow(env, row, c);
      }
    }
  },

  async fetch(request, env) {
    const c = istClock(Date.now());
    return new Response(JSON.stringify({ ok: true, now_ist: c.cur, has_token: Boolean(env.GH_TOKEN), due: DUE }), {
      headers: { 'content-type': 'application/json' },
    });
  },
};
