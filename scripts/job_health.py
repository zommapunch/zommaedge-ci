#!/usr/bin/env python3
"""Did every expected fire actually happen?

The dispatcher Worker is now the only starter for the session jobs, so a dead
Worker, a bad token or a row that stopped firing looks exactly like a quiet day:
the files simply stop moving and every page keeps rendering. This walks the same
schedule the Worker holds, looks for a run at each expected slot in the run
history of both repos, and shouts when one is missing.

This is the RUN-LEVEL half of the health checks, deliberately separate from the
artefact-based check the brief agent runs at 08:35 and 21:00 on the bot's own posts
(levels, cache, the 4pm set, the 8pm settled set). This one answers "did the
dispatcher start the job"; that one answers "did the file the bot posts arrive".
Neither should grow into the other: one failure must not send two lines, because
that is how people stop reading alarms.

It must not be started by the Worker alone - an alarm that depends on the thing
it watches is not an alarm - so it also carries its own cron in this repo. Two
independent starters, one check.

  python3 scripts/job_health.py             # check, print, exit 1 if anything is missing
  python3 scripts/job_health.py --json      # the same as JSON, for a script
  python3 scripts/job_health.py --now 2026-12-24T16:00   # pretend it is that IST time
  python3 scripts/job_health.py --no-telegram

Tokens: GH_TOKEN_CI reads zommaedge-ci, GH_TOKEN_ZO reads zommaedge. In the
workflow they are the runner's own token and ZO_TOKEN.
"""
import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
API = "https://api.github.com"

# The schedule: the DEPLOYED Worker's DUE table (see the note above ROWS).
# Generated from the DEPLOYED worker (worker.js in production), not from the staged file: a row that
# is not deployed yet must not be reported as a missed start. Regenerate after every deploy.
ROWS = [
    ["zommaedge-ci", "events-major-weekly.yml", "08:00", None, None, 1],
    ["zommaedge-ci", "chart-alerts.yml", "08:50", None, None, None],
    ["zommaedge-ci", "chart-alerts.yml", "11:00", None, None, None],
    ["zommaedge-ci", "gex-push.yml", "09:14", None, None, None],
    ["zommaedge-ci", "gex-push.yml", "11:30", None, None, None],
    ["zommaedge-ci", "gex-push.yml", "14:50", None, None, None],
    ["zommaedge-ci", "oi-chain.yml", "08:30", None, None, None],
    ["zommaedge-ci", "oi-chain.yml", "09:14", None, None, None],
    ["zommaedge-ci", "oi-chain.yml", "11:05", None, None, None],
    ["zommaedge-ci", "oi-chain.yml", "12:55", None, None, None],
    ["zommaedge-ci", "scan-data.yml", "18:15", None, None, None],
    ["zommaedge-ci", "scan-data.yml", "21:00", None, None, None],
    ["zommaedge-ci", "scan-alerts.yml", "19:15", None, None, None],
    ["zommaedge-ci", "alerts-eod.yml", "19:20", None, None, None],
    ["zommaedge-ci", "scan-alerts.yml", "21:20", None, None, None],
    ["zommaedge-ci", "oi-chain.yml", "16:20", None, None, None],
    ["zommaedge-ci", "oi-chain.yml", "19:30", None, None, None],
    ["zommaedge-ci", "oi-chain.yml", "20:00", None, None, None],
    ["zommaedge", "deliv-daily.yml", "18:00", None, None, None],
    ["zommaedge", "deliv-daily.yml", "20:30", None, None, None],
    ["zommaedge", "cash-daily.yml", "18:50", None, None, None],
    ["zommaedge-ci", "const-daily.yml", "19:40", None, None, None],
    ["zommaedge-ci", "mcx-quote.yml", "09:00", 15, "23:55", None],
    ["zommaedge-ci", "mcx-quote.yml", "23:55", None, None, None],
    ["zommaedge-ci", "contrib-live.yml", "09:05", None, None, None],
    ["zommaedge-ci", "contrib-live.yml", "11:30", None, None, None],
    ["zommaedge-ci", "contrib-live.yml", "15:10", None, None, None],
    ["zommaedge-ci", "term-fast.yml", "09:05", None, None, None],
    ["zommaedge-ci", "term-fast.yml", "11:00", None, None, None],
    ["zommaedge-ci", "term-fast.yml", "12:50", None, None, None],
    ["zommaedge-ci", "nifty-15s.yml", "09:15", None, None, None],
    ["zommaedge-ci", "nifty-15s.yml", "12:55", None, None, None],
    ["zommaedge-ci", "tape.yml", "09:05", None, None, None],
    ["zommaedge-ci", "tape.yml", "12:50", None, None, None],
    ["zommaedge-ci", "term-intraday.yml", "09:10", None, None, None],
    ["zommaedge-ci", "term-intraday.yml", "11:05", None, None, None],
    ["zommaedge-ci", "term-intraday.yml", "12:55", None, None, None],
    ["zommaedge-ci", "job-health.yml", "08:35", None, None, None],
    ["zommaedge-ci", "job-health.yml", "12:00", None, None, None],
    ["zommaedge-ci", "job-health.yml", "14:30", None, None, None],
    ["zommaedge-ci", "job-health.yml", "16:00", None, None, None],
    ["zommaedge", "opt-snap.yml", "09:10", None, None, None],
    ["zommaedge", "opt-snap.yml", "12:05", None, None, None],
    ["zommaedge-ci", "term-intraday.yml", "12:50", None, None, None],
    ["zommaedge-ci", "term-intraday.yml", "14:45", None, None, None],
    ["zommaedge", "book-record.yml", "09:15", None, None, None],
    ["zommaedge", "book-record.yml", "11:05", None, None, None],
    ["zommaedge", "book-record.yml", "12:55", None, None, None],
    ["zommaedge", "deliv-backfill.yml", "00:00", 15, "23:45", None],
    ["zommaedge", "fii-daily.yml", "08:00", None, None, None],
    ["zommaedge", "fii-daily.yml", "10:45", None, None, None],
    ["zommaedge", "oi-alerts.yml", "09:20", None, None, None],
    ["zommaedge", "oi-alerts.yml", "11:40", None, None, None],
    ["zommaedge", "scan-daily.yml", "16:00", None, None, None],
    ["zommaedge", "streaks-daily.yml", "16:15", None, None, None],
    ["zommaedge", "streaks-daily.yml", "20:30", None, None, None],
    ["zommaedge", "term-daily.yml", "07:00", None, None, None],
    ["zommaedge", "term-daily.yml", "17:00", None, None, None],
    ["zommaedge-ci", "term-topup.yml", "15:35", None, None, None],
    ["zommaedge-ci", "term-topup.yml", "15:50", None, None, None],
    ["zommaedge", "mf-ownership.yml", "08:15", None, None, None],
    ["zommaedge", "mf-ownership.yml", "19:45", None, None, None],
    ["zommaedge", "mtf-daily.yml", "19:15", None, None, None],
    ["zommaedge", "mtf-daily.yml", "19:45", 30, "23:45", None],
    ["zommaedge", "mtf-daily.yml", "00:15", 30, "01:15", None, "prev"],
    ["zommaedge", "mtf-daily.yml", "01:45", None, None, None, "prev"],
    ["zommaedge", "mtf-daily.yml", "02:00", None, None, None, "prev"],
    ["zommaedge", "main-guard.yml", "21:30", None, None, None],
    ["zommaedge", "opt-jpx.yml", "17:00", None, None, [1, 2, 3, 4, 5]],
    ["zommaedge", "opt-cboe.yml", "07:00", None, None, [2, 3, 4, 5, 6]],
    ["zommaedge", "cftc-weekly.yml", "02:45", None, None, [6]],
    ["zommaedge", "oi-weekly.yml", "16:10", None, None, None],
    ["zommaedge-ci", "flip-history.yml", "20:15", None, None, None],
    ["zommaedge-ci", "flip-history.yml", "20:45", None, None, None],
    # fund-daily: NSE posts a session's P/E file at about 09:25 IST the next morning, so the
    # row runs 09:50 Mon-Fri and picks up the previous session's files. It moved there from
    # 18:40 on 26 Dec for that reason. Not Saturday, and this list has to match the Worker's
    # row: NSE publishes no Saturday P/E file (PE_191226 is 404 while the Sunday file
    # PE_201226 exists and carries Friday's close), so a Saturday run finds nothing to read
    # and exits 1. A Saturday in this list therefore asks for a start the Worker never makes,
    # and every Monday check reports fund-daily missing for the Saturday before it.
    ["zommaedge-ci", "fund-daily.yml", "09:50", None, None, [1, 2, 3, 4, 5]],
]

REPOS = {"zommaedge-ci": "zommapunch/zommaedge-ci", "zommaedge": "zommapunch/zommaedge"}
TOKENS = {"zommaedge-ci": os.environ.get("GH_TOKEN_CI", ""),
          "zommaedge": os.environ.get("GH_TOKEN_ZO", "")}
TOLERANCE_MIN = 35          # how late a start may be and still count as that slot
# Before this instant the Worker did not exist, so no slot is judged: every row
# before it was started by hand or by GitHub's cron, and judging them would only
# fill the first alarm with history.
DEPLOYED_AT = dt.datetime(2026, 12, 25, 0, 20, tzinfo=IST)   # 42-row table; the 46-row table went live 11:05 IST and the 65-row table 13:17 IST the 67-row table 13:58 IST the 69-row table 14:07 IST the 70-row table 14:51 IST the 72-row table 15:26 IST the 73-row table 15:45 IST (term-intraday safety net moved 15:40 -> 14:45 at 16:29), both on a holiday, so no earlier slot was due
TELEGRAM_CHAT = os.environ.get("TELEGRAM_CHAT_ID") or "7869346507"

# The other half: a run can exist, look green, and still be producing nothing.
# On 24 Dec the oi-chain run started at 08:25, stopped fetching at 11:29 and sat
# there until it was noticed by eye: every run-level check passed, because the run
# was alive. So each session branch is also watched for movement. A branch that has
# not moved for `stale` minutes inside its own window is a dead pipeline, whatever
# the run list says.
#
#   [repo, branch, first expected push, last expected push, stale after (min), writer]
#
# Windows are the writer's own session, not the market's: term runs to 15:47, contrib
# stops at 15:40, MCX trades to 23:55. The stale threshold is roughly one slow cycle
# plus one missed push, so a single slow fetch does not shout and a stopped loop does.
LIVENESS = [
    ["zommaedge", "oi",      "09:15", "15:45", 10, "oi-chain"],
    ["zommaedge", "live",    "09:15", "15:45", 10, "gex-push"],
    ["zommaedge", "oirec",   "09:15", "15:35", 10, "nifty-15s"],
    ["zommaedge", "book",    "09:15", "15:45", 15, "book-record"],
    ["zommaedge", "term1m",  "09:05", "15:47", 10, "term-fast"],
    ["zommaedge", "term",    "09:10", "15:47", 30, "term-intraday"],
    ["zommaedge", "contrib", "09:05", "15:40", 10, "contrib-live"],
    ["zommaedge", "mcx",     "09:00", "23:55", 40, "mcx-quote"],
    ["zommaedge", "tape",    "09:05", "15:47", 20, "tape-recorder"],
]


def hhmm(s):
    h, m = str(s).split(":")
    return int(h), int(m)


def slots_for(row, day):
    """Every expected start for one row on one IST calendar day."""
    repo, wf, ist, every, until, dow = row
    if isinstance(dow, (list, tuple)):
        if day.isoweekday() not in dow:
            return []
        if day.isoweekday() > 5 and 6 not in dow:
            return []
    elif dow is not None and day.isoweekday() != dow:
        return []
    elif day.isoweekday() > 5:          # the Worker skips weekends unless a row names a dows list
        return []
    h, m = hhmm(ist)
    out = [dt.datetime(day.year, day.month, day.day, h, m, tzinfo=IST)]
    if every:
        uh, um = hhmm(until or ist)
        step = dt.timedelta(minutes=every)
        cur = out[0] + step
        end = dt.datetime(day.year, day.month, day.day, uh, um, tzinfo=IST)
        while cur <= end:
            out.append(cur)
            cur += step
    return out


def window(now):
    """From 08:00 IST on the previous weekday, to now.

    A morning check therefore judges yesterday's whole session; an afternoon
    check judges yesterday's session plus everything due today so far.
    """
    day = now.date() - dt.timedelta(days=1)
    while day.isoweekday() > 5:
        day -= dt.timedelta(days=1)
    return dt.datetime(day.year, day.month, day.day, 8, 0, tzinfo=IST)


def api_get(url, token):
    req = urllib.request.Request(url, headers={
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "User-Agent": "zommaedge-job-health",
    })
    with urllib.request.urlopen(req, timeout=45) as r:
        return json.load(r)


def runs_since(repo_key, wf, since):
    """Every run of one workflow created at or after `since`, newest first."""
    token = TOKENS.get(repo_key) or ""
    if not token:
        return None
    repo = REPOS[repo_key]
    out, page = [], 1
    while page <= 4:
        url = (f"{API}/repos/{repo}/actions/workflows/{wf}/runs"
               f"?per_page=100&page={page}")
        try:
            data = api_get(url, token)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return {"absent": True}
            return {"error": str(e)}
        except Exception as e:
            return {"error": str(e)}
        batch = data.get("workflow_runs") or []
        if not batch:
            break
        for r in batch:
            created = dt.datetime.fromisoformat(r["created_at"].replace("Z", "+00:00"))
            if created >= since:
                out.append({"id": r["id"], "created": created, "event": r["event"],
                            "status": r["status"], "conclusion": r["conclusion"],
                            "updated": dt.datetime.fromisoformat(r["updated_at"].replace("Z", "+00:00"))})
        oldest = dt.datetime.fromisoformat(batch[-1]["created_at"].replace("Z", "+00:00"))
        if oldest < since or len(batch) < 100:
            break
        page += 1
    return out


CALENDARS = [("holidays.json", "HOLIDAYS_PATH"), ("holidays-mcx.json", "HOLIDAYS_MCX_PATH")]


def calendar_paths():
    """Both calendars the Worker reads, and where this script found each one.

    One calendar expiring is the same failure as both: the Worker would treat every day
    as a trading day on that exchange and nothing would say so.
    """
    here = os.path.dirname(os.path.abspath(__file__))
    out = []
    for label, env in CALENDARS:
        found = None
        for p in (os.environ.get(env), os.path.join(here, "..", label),
                  os.path.join(here, label), label):
            if p and os.path.exists(p):
                found = p
                break
        out.append((label, found))
    return out


def valid_through_of(path):
    try:
        return json.load(open(path)).get("valid_through")
    except Exception:
        return None


def holiday_dates():
    """The NSE holiday calendar, from this repo's holidays.json.

    Returns (set_of_dates, note, valid_through). A missing or broken calendar is a note, not a
    reason to stay quiet: a false alarm is cheaper than a silent holiday-only bug.
    """
    here = os.path.dirname(os.path.abspath(__file__))
    for p in (os.environ.get("HOLIDAYS_PATH"),
              os.path.join(here, "..", "holidays.json"),
              os.path.join(here, "holidays.json"),
              "holidays.json"):
        if p and os.path.exists(p):
            try:
                d = json.load(open(p))
                return ({h["date"] for h in d.get("holidays") or []}, None,
                        d.get("valid_through"))
            except Exception as e:
                return set(), f"holiday calendar unreadable ({e})", None
    return set(), "holiday calendar not found - judging every weekday", None


def branch_tip(repo_key, branch):
    """When the branch last moved, by COMMITTER date.

    Committer, not author: term and live force-push a rewritten tree, and the oi
    job preserves the original author date, so the author date says nothing about
    when the writer last ran.
    """
    token = TOKENS.get(repo_key) or ""
    if not token:
        return {"error": "no token"}
    url = (f"{API}/repos/{REPOS[repo_key]}/commits"
           f"?sha={urllib.parse.quote(branch)}&per_page=1")
    # Two attempts, a couple of seconds apart. One blip is a blip; two in a row is a
    # broken token, and a check that cannot read its source must say so out loud
    # rather than pass for "all fine".
    err = None
    for attempt in (1, 2):
        try:
            data = api_get(url, token)
            if not data:
                err = "branch has no commits"
            else:
                c = data[0]["commit"]["committer"]["date"]
                return {"committed": dt.datetime.fromisoformat(c.replace("Z", "+00:00"))}
        except urllib.error.HTTPError as e:
            err = f"HTTP {e.code}"
        except Exception as e:
            err = str(e)
        if attempt == 1:
            time.sleep(2)
    return {"error": err or "unknown"}


def liveness(now, holidays):
    """Every session branch that should be moving right now and is not.

    Returns (stalled, blind). `blind` is not "not checked": a branch we could not
    read twice is an alarm, because the whole point of the check is that a silent
    monitor looks exactly like a healthy one.
    """
    stalled, blind = [], []
    for repo_key, branch, first, last, stale, who in LIVENESS:
        fh, fm = hhmm(first)
        lh, lm = hhmm(last)
        d = now.date()
        start = dt.datetime(d.year, d.month, d.day, fh, fm, tzinfo=IST)
        end = dt.datetime(d.year, d.month, d.day, lh, lm, tzinfo=IST)
        if not (start <= now <= end):
            continue
        if start < DEPLOYED_AT:          # the Worker did not own this slot yet
            continue
        # Give a just-started writer one full stale window before judging it.
        if now < start + dt.timedelta(minutes=stale):
            continue
        tip = branch_tip(repo_key, branch)
        if "error" in tip:
            blind.append({"branch": branch, "writer": who, "error": tip["error"]})
            continue
        age = (now - tip["committed"]).total_seconds() / 60.0
        if age > stale:
            stalled.append({"branch": branch, "writer": who,
                            "last": tip["committed"].astimezone(IST).strftime("%H:%M"),
                            "age_min": int(age)})
    return stalled, blind


def telegram_probe():
    """Send one labelled test line and print what Telegram actually answered.

    A dropped alarm looks exactly like no alarm, so this prints the response BODY and
    judges it on Telegram's own ok flag: Telegram can answer 200 with ok:false inside,
    and a status code alone would call that a success. Run it before the day's first
    real check, so a broken alarm is found on a quiet morning rather than on the
    morning something is actually missing.
    """
    token = os.environ.get("TELEGRAM_TOKEN", "")
    if not token:
        print("probe: no TELEGRAM_TOKEN in the environment - nothing was sent, so the alarm is dead")
        return 1
    body = urllib.parse.urlencode({
        "chat_id": TELEGRAM_CHAT,
        "text": ("test, not an alert: the job-health alarm can reach this chat "
                 "(probe run by hand; nothing is wrong)"),
        "disable_web_page_preview": "true"}).encode()
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, data=body), timeout=30)
        raw = r.read().decode("utf-8", "replace")
        print(f"probe: HTTP {r.status} body: {raw}")
        try:
            ok = bool(json.loads(raw).get("ok"))
        except Exception:
            ok = False
        print("probe: DELIVERED" if ok else "probe: FAILED - Telegram answered but ok is not true")
        return 0 if ok else 1
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        print(f"probe: HTTP {e.code} body: {raw}")
        print("probe: FAILED - Telegram rejected the message; the alarm cannot send")
        return 1
    except Exception as e:
        print(f"probe: FAILED - {type(e).__name__}: {e}")
        return 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--now", default=None, help="IST time to judge against (YYYY-MM-DDTHH:MM)")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--no-telegram", action="store_true")
    ap.add_argument("--lookback-days", type=int, default=0)
    ap.add_argument("--probe-telegram", action="store_true",
                    help="send one labelled test line to Telegram, print the response body, send nothing else")
    ap.add_argument("--liveness-only", action="store_true",
                    help="skip the run-level half and only ask whether the branches are moving")
    ap.add_argument("--assume-missing", action="append", default=[],
                    metavar="WF@HH:MM",
                    help="pretend this expected start never happened, to prove the alarm "
                         "without touching the Worker's table (test only)")
    ap.add_argument("--dedupe-file", default="",
                    help="remember the last alarm sent here, so the same one is not repeated "
                         "inside --dedupe-minutes")
    ap.add_argument("--dedupe-minutes", type=int, default=60,
                    help="how long the same alarm stays quiet (default 60)")
    a = ap.parse_args()

    # A forced miss for proving the alarm end to end: the row is appended to the
    # schedule, so it goes through the same path as a real missing start.
    for spec in a.assume_missing:
        wf, _, hhmm = spec.partition("@")
        if not wf or not hhmm:
            print(f"--assume-missing wants WF@HH:MM, got {spec!r}", file=sys.stderr)
            return 2
        ROWS.append(["zommaedge-ci", wf, hhmm, None, None, None])

    if a.probe_telegram:            # before any checking: is the alarm reachable at all?
        return telegram_probe()

    if a.now:
        now = dt.datetime.fromisoformat(a.now).replace(tzinfo=IST)
    else:
        now = dt.datetime.now(IST)
    since = window(now)
    if a.lookback_days:
        since = now - dt.timedelta(days=a.lookback_days)

    # Read the calendar BEFORE the run-level loop: on a holiday the Worker skips every
    # row, so a holiday day must never be judged for missing starts. Judging it made
    # every post-holiday morning report a whole day of false misses (25 Dec 2026: 19 of
    # them, on the first run after the 37-row deploy).
    holidays, holiday_note, cal_valid = holiday_dates()

    # A calendar that runs out stops matching, so every holiday becomes a trading day and
    # the check keeps passing. Warn inside the last fortnight AND keep warning after the
    # date has passed: the day it passes is the day that matters, and a quiet fortnight is
    # exactly when a warning gets missed.
    cal_warn = []
    for label, path in calendar_paths():
        if not path:
            cal_warn.append(f"{label} not found - that calendar is not being watched")
            continue
        valid = valid_through_of(path)
        if not valid:
            cal_warn.append(f"{label} has no valid_through - its expiry cannot be watched")
            continue
        try:
            vt = dt.date.fromisoformat(str(valid))
        except Exception:
            cal_warn.append(f"{label} valid_through is unreadable ({valid!r})")
            continue
        left = (vt - now.date()).days
        if left < 0:
            cal_warn.append(f"{label} valid_through {vt.isoformat()} PASSED {-left} day(s) ago - "
                            f"every holiday now reads as a trading day; refresh the calendar")
        elif left <= 14:
            cal_warn.append(f"{label} valid_through {vt.isoformat()} is {left} day(s) away - "
                            f"refresh the calendar before then")

    # One API call per (repo, workflow), then judge every slot against it.
    cache, missing, untested = {}, [], []
    days = []
    d = since.date()
    while d <= now.date():
        if d.isoformat() not in holidays:
            days.append(d)
        d += dt.timedelta(days=1)

    for row in ([] if a.liveness_only else ROWS):
        repo_key, wf = row[0], row[1]
        key = (repo_key, wf)
        if key not in cache:
            cache[key] = runs_since(repo_key, wf, since)
        runs = cache[key]
        if runs is None:                 # no token for that repo
            note = f"{repo_key}/{wf}: no token to read its runs"
            if note not in untested:
                untested.append(note)
            continue
        if isinstance(runs, dict) and runs.get("error"):
            note = f"{repo_key}/{wf}: could not read its runs ({runs['error'][:80]})"
            if note not in untested:
                untested.append(note)
            continue
        if isinstance(runs, dict) and runs.get("absent"):
            note = f"{repo_key}/{wf}: workflow not found - row not deployed yet"
            if note not in untested:
                untested.append(note)
            continue
        tol = dt.timedelta(minutes=(row[3] or TOLERANCE_MIN))
        # A row marked 'prev' fires after midnight and belongs to the session that ended
        # the evening before (MTF's retry ladder). It is due only when the PREVIOUS day
        # was a trading day, so a Monday 00:15 slot is not a miss and a Saturday one is
        # the Worker doing its job, not a stray.
        prev_day_row = len(row) > 6 and row[6] == "prev"
        for day in days:
            if prev_day_row:
                pd = day - dt.timedelta(days=1)
                if pd.isoweekday() > 5 or pd.isoformat() in holidays:
                    continue
            for slot in slots_for(row, day):
                if slot > now or slot < DEPLOYED_AT:
                    continue
                hit = None
                # A still-running loop only counts as the row's intent in place when
                # the row is meant to cover the close. Tape's 09:05 run has a
                # 330-minute cap and ends around 14:35, so it used to silence the
                # 12:50 slot while never reaching the close - and the check printed
                # all-clear. Rows that do cover the close keep the old behaviour.
                covers_close = bool(row[7]) if len(row) > 7 else False
                for r in runs:
                    if slot <= r["created"] <= slot + tol:
                        hit = r
                        break
                    if (covers_close and r["created"] < slot
                            and (r["conclusion"] is None or r["updated"] > slot)):
                        hit = r
                        print(f"{slot.strftime('%H:%M')} satisfied by the "
                              f"{r['created'].astimezone(IST).strftime('%H:%M')} run still in progress")
                        break
                if hit is None:
                    missing.append({"repo": repo_key, "workflow": wf,
                                    "slot": slot.strftime("%a %d %b %H:%M IST")})

    # Collapse per workflow so a dead Worker reads as one line, not 174.
    by_wf = {}
    for m in missing:
        k = f"{m['repo']}/{m['workflow']}"
        by_wf.setdefault(k, []).append(m["slot"])

    # The artefact half: a run that exists but has stopped producing.
    stalled, blind = [], []
    closed = None
    if now.date().isoformat() in holidays:
        closed = f"{now.date().isoformat()} is an NSE holiday - no session expected, liveness not judged"
    elif now.isoweekday() > 5:
        closed = "weekend - no session expected, liveness not judged"
    else:
        stalled, blind = liveness(now, holidays)
        if holiday_note:            # missing or unreadable calendar: judged, but say so
            untested.append(holiday_note)

    lines = []
    if by_wf:
        lines.append(f"dispatcher health (run level): {len(missing)} expected start(s) did not fire")
        for k in sorted(by_wf):
            slots = by_wf[k]
            shown = ", ".join(slots[:4]) + (f" (+{len(slots) - 4} more)" if len(slots) > 4 else "")
            lines.append(f"- {k}: {len(slots)} missing - {shown}")
        lines.append(f"window: {since.strftime('%a %d %b %H:%M IST')} to {now.strftime('%a %d %b %H:%M IST')}")
        lines.append("a missing start means the row did not fire: the Worker, its token, or that row.")

    if stalled:
        lines.append(f"pipeline liveness: {len(stalled)} branch(es) stopped moving mid-session")
        for st in stalled:
            lines.append(f"- {st['branch']} ({st['writer']}): last push {st['last']}, "
                         f"{st['age_min']} min ago - the run can be green and still be producing nothing")
        lines.append(f"judged at {now.strftime('%H:%M IST')}")

    if blind:
        who = ", ".join(b["branch"] for b in blind)
        lines.append(f"pipeline liveness is BLIND: could not read {len(blind)} branch tip(s) "
                     f"twice in a row ({who})")
        for b in blind:
            lines.append(f"- {b['branch']} ({b['writer']}): {b['error']}")
        lines.append("this is not 'all fine' - those pipelines are unmonitored until the read works again")

    if not lines:
        span = f"{since.strftime('%a %d %b %H:%M IST')} to {now.strftime('%a %d %b %H:%M IST')}"
        if closed:
            lines.append(closed)
        elif a.liveness_only:
            lines.append(f"pipeline liveness ok at {now.strftime('%a %d %b %H:%M IST')}: "
                         f"every session branch that should be moving is moving")
        else:
            lines.append(f"dispatcher health ok: every expected start fired in the window {span}, "
                         f"and every session branch that should be moving is moving")
    elif closed:
        lines.append(closed)

    if cal_warn:
        lines.append("holiday calendar: " + "; ".join(cal_warn))

    if untested:
        lines.append("not checked: " + "; ".join(untested))

    text = "\n".join(lines) if lines else f"nothing to check at {now.strftime('%a %d %b %H:%M IST')}"
    if a.json:
        print(json.dumps({"ok": not by_wf and not stalled and not blind and not cal_warn, "missing": missing,
                          "calendar": cal_warn,
                          "stalled": stalled, "blind": blind, "untested": untested,
                          "window_from": since.isoformat(), "window_to": now.isoformat()}, indent=1))
    else:
        print(text)

    # Only shout when something is actually missing: a daily "all ok" is noise the
    # user learns to ignore, and then the one that matters goes unread.
    token = os.environ.get("TELEGRAM_TOKEN", "")
    alarm = bool(by_wf or stalled or blind or cal_warn)
    # The same alarm inside the dedupe window is not news: a dead Worker would
    # otherwise send one of these every half hour until someone reads it.
    fingerprint = json.dumps({
        "missing": sorted(f"{m['repo']}/{m['workflow']}@{m['slot']}" if isinstance(m, dict) else str(m)
                          for m in missing),
        "stalled": sorted(str(s.get("branch") if isinstance(s, dict) else s) for s in stalled),
        "blind": sorted(str(b.get("branch") if isinstance(b, dict) else b) for b in blind),
        "calendar": sorted(str(c) for c in cal_warn),
    }, sort_keys=True)
    repeated = False
    if alarm and a.dedupe_file:
        try:
            with open(a.dedupe_file, encoding="utf-8") as fh:
                last = json.load(fh)
            if last.get("fingerprint") == fingerprint:
                age_min = (now - dt.datetime.fromisoformat(last["at"])).total_seconds() / 60.0
                if age_min < a.dedupe_minutes:
                    repeated = True
                    print(f"same alarm {age_min:.0f} min ago: not repeated "
                          f"(quiet for {a.dedupe_minutes} min)")
        except Exception:
            pass          # no state yet, or unreadable: send, it is the safe direction

    if alarm and token and not a.no_telegram and not repeated:
        body = urllib.parse.urlencode({"chat_id": TELEGRAM_CHAT, "text": text,
                                       "disable_web_page_preview": "true"}).encode()
        try:
            urllib.request.urlopen(
                urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=body),
                timeout=30)
            if a.dedupe_file:
                os.makedirs(os.path.dirname(a.dedupe_file) or ".", exist_ok=True)
                with open(a.dedupe_file, "w", encoding="utf-8") as fh:
                    json.dump({"fingerprint": fingerprint, "at": now.isoformat()}, fh)
        except Exception as e:
            print(f"telegram send failed: {e}", file=sys.stderr)

    return 1 if alarm else 0


def crash(exc):
    """A check that crashes is a check that says nothing. Say that instead."""
    import traceback
    traceback.print_exception(type(exc), exc, exc.__traceback__)
    token = os.environ.get("TELEGRAM_TOKEN", "")
    if token:
        body = urllib.parse.urlencode({
            "chat_id": TELEGRAM_CHAT,
            "text": ("job health CRASHED - no check ran, so nothing below is a pass: "
                     f"{type(exc).__name__}: {exc}"),
            "disable_web_page_preview": "true"}).encode()
        try:
            urllib.request.urlopen(
                urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=body),
                timeout=30)
        except Exception as e:
            print(f"telegram send failed: {e}", file=sys.stderr)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except BaseException as e:
        crash(e)
        sys.exit(1)
