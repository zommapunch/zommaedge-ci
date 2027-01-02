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
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
API = "https://api.github.com"

# The schedule: the DEPLOYED Worker's DUE table, generated - never hand-kept.
#
# scripts/gen_job_health_rows.mjs reads the Worker body that was deployed and writes
# scripts/job_health_rows.json. This loads that file. A hand-kept copy of the schedule
# goes stale on the next deploy, and the rows it misses are the newest ones - which is
# how the 29 Dec 09:20 check came to report four slots that the Worker had correctly
# skipped and one row (job-health 08:35) that had been moved the night before.
#
# If the file is missing the check refuses to run: judging an empty schedule would
# print all-clear, which is worse than not running at all.
#
# WHERE A ROW IS JUDGED (decided 30 Dec 2026, on main's 20:45 instruction of 29 Dec:
# "a row that is judged by neither must be impossible to add silently").
#
# Every row is judged in the repo its own repo_key names - the repo the Worker
# dispatches it in. That repo is the row's HOME, and its run history is read with the
# token below. load_rows() refuses to run when a row names a repo with no home here:
# a row nobody reads is the one failure this file exists to catch.
#   zommaedge-ci -> GH_TOKEN_CI, the runner's own GITHUB_TOKEN (Actions: read on ci).
#   zommaedge    -> GH_TOKEN_ZO, a PAT that needs Actions: Read on the private repo.
#                 As of 30 Dec it does not have it: the commits API answers 200 with the
#                 same token while /actions answers 403 "Resource not accessible by
#                 personal access token". So that repo is an alarm state, not a skip.
# As of 29 Dec 17:15Z every row in the deployed table is home zommaedge-ci. The
# cross-repo lookup further down exists only to explain a slot that fired in zommaedge
# BEFORE its row moved, and it is reported as part of the unreadable-repo alarm.
TOKEN_ENV = {"zommaedge-ci": "GH_TOKEN_CI", "zommaedge": "GH_TOKEN_ZO"}

ROWS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "job_health_rows.json")

# The repos this account has, by the key a row uses. LIVENESS below reads branches in
# these, so they are known before the table is loaded; the table may add more.
REPO_NAMES = {"zommaedge-ci": "zommapunch/zommaedge-ci",
              "zommaedge": "zommapunch/zommaedge"}


# A committed snapshot is only the deployed schedule if it is recent. Older than this and
# the check refuses to judge rather than reporting a stale table as a live verdict.
SNAPSHOT_MAX_HOURS = 24


def load_rows():
    """(rows, repos, generated_from, body_sha256, row_count) from the generated table."""
    try:
        with open(ROWS_PATH) as f:
            doc = json.load(f)
    except FileNotFoundError:
        print("job_health_rows.json is missing: regenerate it with "
              "gen_job_health_rows.mjs against the deployed Worker body. "
              "Refusing to judge an empty schedule.", file=sys.stderr)
        raise SystemExit(2)
    # Every row must name a home repo AND the repo's full name before anything is
    # judged. A row missing either is a row that would be skipped by every repo and
    # read as health, so the whole check refuses instead.
    raw = doc.get("rows") or []
    homeless = sorted({str(r.get("repo_key")) for r in raw
                       if r.get("repo_key") not in TOKEN_ENV})
    if homeless:
        print("job_health_rows.json has rows whose repo has no declared home: "
              + ", ".join(homeless) + ". Add the repo to TOKEN_ENV and give it a token "
              "before adding its rows - a row judged by neither repo passes quietly. "
              "Refusing to judge.", file=sys.stderr)
        raise SystemExit(2)
    nameless = sorted({str(r.get("workflow")) for r in raw if not r.get("repo")})
    if nameless:
        print("job_health_rows.json has rows with no full repo name: "
              + ", ".join(nameless) + ". Refusing to judge a row that names no repo.",
              file=sys.stderr)
        raise SystemExit(2)
    rows, repos = [], dict(REPO_NAMES)
    for r in raw:
        key = r["repo_key"]
        repos[key] = r["repo"]
        dow = r.get("dows") or r.get("dow")
        # [repo_key, workflow, ist, every, until, dow, "prev"|None, handover]
        rows.append([key, r["workflow"], r["ist"], r.get("every"), r.get("until"), dow,
                     "prev" if r.get("prev") else None, bool(r.get("handover")),
                     r.get("dom"), r.get("first_seen"), r.get("coverWindowMin")])
    if not rows:
        print("job_health_rows.json has no rows: refusing to judge an empty schedule.",
              file=sys.stderr)
        raise SystemExit(2)
    # A committed snapshot is only the schedule if it was generated from the body that is
    # actually deployed. When it was not, every verdict below is about a table that may no
    # longer exist - and it reads exactly like a live alarm, which is how a red list can sit
    # for a day with nobody able to act on it. Refuse instead, and say which file is stale.
    gen_at = str(doc.get("generated_at") or "")
    try:
        gen_dt = dt.datetime.fromisoformat(gen_at.replace("Z", "+00:00"))
    except Exception:
        gen_dt = None
    if gen_dt is None:
        print("snapshot stale, cannot judge: scripts/job_health_rows.json carries no readable "
              "generated_at (" + (gen_at or "missing") + "). Regenerate it from the deployed "
              "Worker body with scripts/gen_job_health_rows.mjs.", file=sys.stderr)
        raise SystemExit(3)
    age_h = (dt.datetime.now(dt.timezone.utc) - gen_dt).total_seconds() / 3600.0
    if age_h > SNAPSHOT_MAX_HOURS:
        print("snapshot stale, cannot judge: scripts/job_health_rows.json was generated at "
              + gen_at + " (%.1f hours ago, limit %d) from %s. It is not the deployed schedule, "
              "so any missing start below would be a verdict on a table that may have changed. "
              "Regenerate it from the deployed Worker body with scripts/gen_job_health_rows.mjs."
              % (age_h, SNAPSHOT_MAX_HOURS, doc.get("generated_from", "?")), file=sys.stderr)
        raise SystemExit(3)
    return (rows, repos, doc.get("generated_from", "?"),
            doc.get("body_sha256", ""), doc.get("row_count", len(rows)))


ROWS, REPOS, ROWS_SOURCE, ROWS_SHA, ROWS_COUNT = load_rows()
# The token for each repo, from the map declared above the table.
TOKENS = {k: os.environ.get(v, "") for k, v in TOKEN_ENV.items()}
TOLERANCE_MIN = 35          # how late a start may be and still count as that slot
# A loop started before the 24-hour window can still be alive inside it, and the Worker's
# already_running skip makes it that row's work being done. The run list has to reach back far
# enough to see it: on 2 Jan the oirec 09:15 loop (created 09:15, alive until 15:15) covered
# every tick of its 09:20-12:40 recovery row, but it was created before the window opened, so
# it was not in the list and 26 correct skips were reported as 26 missing starts. Eight hours
# covers the longest run cap in the table (oirec 385 minutes, tape 5h30m, term-intraday 190).
COVER_LOOKBACK = dt.timedelta(hours=8)
# The instant every session row's home became ci. Both migrated workflows were on ci
# main by 29 Dec 17:15Z (main, 22:45) and the Worker dispatched them there from then on.
# The cross-repo lookup below is limited to slots before this: a slot AFTER it that is
# missing in its home repo is a MISS, not an unjudged slot - otherwise one unreadable
# repo would mask every real miss, which is the blind-watchdog failure again.
MIGRATED_AT = dt.datetime(2026, 12, 29, 17, 15, tzinfo=dt.timezone.utc)
# An unjudged slot older than this is history, not a page (main, 30 Dec 06:01: "do not
# alarm at all for unjudged slots older than 24 hours ... they do not need a person").
# It is still counted and named on a quiet line, so a slot that cannot be judged is
# never invisible - it just does not wake anyone up.
HISTORY_HOURS = 24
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
    # The writer label is oirec, not nifty-15s: nifty-15s.yml is being deleted tonight and the
    # branch is written by oirec. An alarm that blames a job that no longer exists sends the
    # next person to a workflow that is not there (main, 30 Dec 08:46).
    ["zommaedge", "oirec",   "09:15", "15:35", 10, "oirec"],
    ["zommaedge", "book",    "09:15", "15:45", 15, "book-record"],
    ["zommaedge", "term1m",  "09:05", "15:47", 10, "term-fast"],
    ["zommaedge", "term",    "09:10", "15:47", 30, "term-intraday"],
    ["zommaedge", "contrib", "09:05", "15:40", 10, "contrib-live"],
    ["zommaedge", "tape",    "09:05", "15:47", 20, "tape-recorder"],
]


def hhmm(s):
    h, m = str(s).split(":")
    return int(h), int(m)


def slots_for(row, day):
    """Every expected start for one row on one IST calendar day."""
    repo, wf, ist, every, until, dow = row[:6]
    dom = row[8] if len(row) > 8 else None
    if dom:
        # A monthly row (the two Yahoo sweeps, on the 1st and the 2nd). The Worker fires
        # it on that day of the month, weekend or not - always:true in the table. Judged
        # as an every-weekday row it would be reported missing every morning that is not
        # that day, which is a false alarm on the channel that has to stay trustworthy.
        try:
            return [dt.datetime(day.year, day.month, day.day, *hhmm(ist), tzinfo=IST)] \
                if day.day == int(dom) else []
        except (TypeError, ValueError):
            pass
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


def covers_slot(run, slot):
    """Was this run ALIVE at `slot`?

    The Worker skips a row while its workflow has a run in progress, so a run that was
    running at the slot IS that row's work being done. The question has to be asked about
    the slot, not about now: the check usually runs after the loops have finished, and
    asking "is it in progress now" turned every correct skip into a miss - on 31 Dec that
    was 39 of 40. A run still in progress at check time still covers the slot; so does one
    that ended after it.
    """
    if not run or run.get("created") is None:
        return False
    if run["created"] >= slot:
        return False
    if run.get("status") == "in_progress":
        return True
    return bool(run.get("updated") and run["updated"] >= slot)


def never_started(run, now, limit_min=10):
    """A run that was created but never started is not a start.

    GitHub creates the run as soon as the row fires and only then looks for a
    runner: on 29 Dec fii-daily sat `queued` with zero jobs for 26 minutes and
    every "did the row fire" check passed, because a run existed. Ten minutes is
    long enough for a cold runner and short enough to catch a stuck queue.
    """
    if not isinstance(run, dict):
        return False
    if run.get("status") not in ("queued", "pending"):
        return False
    return (now - run["created"]).total_seconds() / 60.0 > limit_min


def window(now):
    """The last 24 hours, ending now.

    Rolling, not "08:00 on the previous weekday". The older window started at 08:00 and so left
    every overnight slot unjudged - and overnight is where a real outage hides: on 30 Dec the
    Worker dispatched nothing between 00:00 and 07:45 and a window that began at 08:00 could not
    see it. A rolling 24 hours covers exactly the same session coverage plus the night before it,
    and it does not balloon to three days on a Monday the way "previous weekday" does. Slots
    before `since` are skipped below, so the window and the slots now agree by construction.
    """
    return now - dt.timedelta(hours=24)


def api_get(url, token):
    req = urllib.request.Request(url, headers={
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "User-Agent": "zommaedge-job-health",
    })
    with urllib.request.urlopen(req, timeout=45) as r:
        return json.load(r)


def reason(e):
    """GitHub's own words for a refused read, so the alarm can name the cause."""
    try:
        body = json.loads(e.read().decode("utf-8", "replace"))
        return str(body.get("message") or "")
    except Exception:
        return ""


def blind_entry(blind_repos, repo_key, error):
    b = blind_repos.setdefault(repo_key, {"repo": REPOS.get(repo_key, repo_key),
                                          "error": error or "unreadable",
                                          "home_rows": set(),   # rows homed there: every slot unjudged now
                                          "fallback": set(),    # rows whose pre-migration slot is unjudged
                                          "recent": set(),      # slot keys inside HISTORY_HOURS
                                          "old": set()})        # slot keys older than that: quiet
    if error and (not b.get("error") or b["error"] == "unreadable"):
        b["error"] = error
    return b


def note_blind(blind_repos, repo_key, wf, error):
    """A row's HOME repo could not be read: that row is unjudged right now.

    This is an alarm state, not a skip: there is no history to file it under, because
    every slot of that row is unjudged today.
    """
    b = blind_entry(blind_repos, repo_key, error)
    if wf:
        b["home_rows"].add(wf)


def note_blind_slots(blind_repos, repo_key, wf, error, slots, now):
    """Slots a row's own repo did not fire, which the OTHER repo may have served.

    The other repo is only consulted for slots before MIGRATED_AT, so these are always
    pre-migration slots. Older than HISTORY_HOURS they are history: counted and named,
    never alarmed. A slot inside the window is a real "I cannot tell", and it alarms.
    """
    b = blind_entry(blind_repos, repo_key, error)
    if wf:
        b["fallback"].add(wf)
    cutoff = now - dt.timedelta(hours=HISTORY_HOURS)
    for s in slots:
        key = f"{wf}@{s.strftime('%a %d %b %H:%M')}"
        (b["recent"] if s >= cutoff else b["old"]).add(key)


def workflow_file_exists(repo_key, wf):
    """Does the other repo even have this workflow file?

    The question the cross-repo fallback asks is "could this slot have been served in
    the other repo". That is answered by whether the FILE is there, and the contents API
    answers it with the token we already hold. Asking the Actions API instead made the
    whole check go BLIND on 30 Dec: oirec.yml, mcx-quote.yml, contrib-live.yml,
    option-premium-refresh.yml and term-intraday.yml have never existed in
    zommapunch/zommaedge, the token has no Actions: read there, so every such question
    came back 403 - and a 403 was read as "cannot see" for the repo. A workflow with no
    file there cannot have run there: that is an answer, not a gap (main, 30 Dec 09:29).

    True / False / None (None = the file itself could not be read, which stays a gap).
    """
    token = TOKENS.get(repo_key) or ""
    if not token:
        return None
    url = f"{API}/repos/{REPOS[repo_key]}/contents/.github/workflows/{wf}"
    try:
        api_get(url, token)
        return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        return None
    except Exception:
        return None


def runs_since(repo_key, wf, since):
    """Every run of one workflow created at or after `since` - and, before that, any run created
    up to COVER_LOOKBACK earlier, so a long loop that was already alive when the window opened is
    still visible to covers_slot(). Slots before `since` are filtered out by the caller."""
    token = TOKENS.get(repo_key) or ""
    if not token:
        return None
    repo = REPOS[repo_key]
    floor = since - COVER_LOOKBACK
    out, page = [], 1
    while page <= 4:
        url = (f"{API}/repos/{repo}/actions/workflows/{wf}/runs"
               f"?per_page=100&page={page}")
        try:
            data = api_get(url, token)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return {"absent": True}
            # Not "absent": the workflow may be there and we may not be allowed to look.
            # The two must never read the same, so this carries the code and the repo.
            return {"error": f"HTTP {e.code} {reason(e)}", "repo": REPOS[repo_key],
                    "unreadable": True}
        except Exception as e:
            return {"error": f"{type(e).__name__}: {e}", "repo": REPOS[repo_key],
                    "unreadable": True}
        batch = data.get("workflow_runs") or []
        if not batch:
            break
        for r in batch:
            created = dt.datetime.fromisoformat(r["created_at"].replace("Z", "+00:00"))
            if created >= floor:
                out.append({"id": r["id"], "created": created, "event": r["event"],
                            "status": r["status"], "conclusion": r["conclusion"],
                            "updated": dt.datetime.fromisoformat(r["updated_at"].replace("Z", "+00:00"))})
        oldest = dt.datetime.fromisoformat(batch[-1]["created_at"].replace("Z", "+00:00"))
        if oldest < floor or len(batch) < 100:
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


RECEIPT_ISSUE = 2      # the Worker comments here for every dispatch GitHub did not accept

def dispatch_receipts(since, now):
    """Rejected dispatches the Worker reported on the receipts issue.

    A dispatch GitHub rejects leaves no run behind, so the run list cannot tell it
    from a dispatch that was never made - which is how deliv-daily's 21:15 row and
    world-feed's 23:15 row both looked like nothing at all. The Worker now comments
    on the receipts issue for every non-204, and that comment is the only record the
    attempt happened. This reads them, and it never turns a comment it cannot read
    into silence: the caller prints the count either way.
    """
    token = TOKENS.get("zommaedge-ci", "")
    slug = REPO_NAMES.get("zommaedge-ci", "")
    if not token or not slug:
        return [], -1
    url = ("https://api.github.com/repos/%s/issues/%d/comments?since=%s&per_page=100"
           % (slug, RECEIPT_ISSUE,
              urllib.parse.quote(since.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))))
    try:
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token,
                                                   "Accept": "application/vnd.github+json",
                                                   "User-Agent": "job-health"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            comments = json.load(resp) or []
    except Exception:
        return [], -1          # could not read is not the same as none
    out = []
    for c in comments:
        body = c.get("body") or ""
        wf = re.search(r"([A-Za-z0-9_.\-]+\.ya?ml)", body)
        code = re.search(r"\b([45]\d\d)\b", body)
        due = re.search(r"\b(\d{2}:\d{2})\b", body)
        if not (wf and code):
            continue           # counted as unparseable by the caller, never as nothing
        out.append({"workflow": wf.group(1), "status": code.group(1),
                    "due": due.group(1) if due else "?", "at": c.get("created_at", "")})
    return out, len(comments)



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
    suppressed = [0]   # slots a run alive at the slot covered: by design, not misses
    sup_detail = []    # each of those, named, so a suppression never disappears silently
    wf_exists = {}                   # (repo_key, workflow) -> True/False/None, asked once
    absent_pairs = set()             # (repo_key, workflow) with no file in that repo at all

    def has_file(repo_key, wf):
        """Cached: does repo_key have .github/workflows/wf? None when it cannot be read."""
        if (repo_key, wf) not in wf_exists:
            wf_exists[(repo_key, wf)] = workflow_file_exists(repo_key, wf)
        if wf_exists[(repo_key, wf)] is False:
            absent_pairs.add((repo_key, wf))
        return wf_exists[(repo_key, wf)]
    # repo_key -> {repo, error, workflows, slots}: rows whose HOME could not be read.
    # This is its own alarm state, not a "not checked" row: on 29 Dec 20:35 the check
    # printed 25 workflows in one not-checked line, said "dispatcher health ok" above
    # it and exited 0, which is a blind watchdog reporting health.
    blind_repos = {}
    nj, nj_unreadable = {}, {}       # slots skipped because the other repo is unreadable
    days = []
    d = since.date()
    while d <= now.date():
        if d.isoformat() not in holidays:
            days.append(d)
        d += dt.timedelta(days=1)

    qslots = {}                 # workflow -> slots whose run was created but never started
    for row in ([] if a.liveness_only else ROWS):
        repo_key, wf = row[0], row[1]
        key = (repo_key, wf)
        if key not in cache:
            cache[key] = runs_since(repo_key, wf, since)
        runs = cache[key]
        if runs is None:                 # the row's own home has no token: unjudged
            note_blind(blind_repos, repo_key, wf,
                       "no token in " + TOKEN_ENV.get(repo_key, "an undeclared env var"))
            continue
        if isinstance(runs, dict) and runs.get("error"):
            note_blind(blind_repos, repo_key, wf, runs["error"])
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
        # A row is judged from the instant it was first deployed, never from before that: the
        # snapshot stamps first_seen, and a row added today must not be reported missing for
        # hours yesterday in which it did not exist. On 31 Dec, the day the window became a
        # rolling 24 hours, world-feed alone would have contributed 189 such misses.
        row_floor = DEPLOYED_AT
        if len(row) > 9 and row[9]:
            try:
                row_floor = max(row_floor, dt.datetime.fromisoformat(
                    str(row[9]).replace("Z", "+00:00")))
            except Exception:
                pass
        for day in days:
            if prev_day_row:
                pd = day - dt.timedelta(days=1)
                if pd.isoweekday() > 5 or pd.isoformat() in holidays:
                    continue
            for slot in slots_for(row, day):
                # A slot before the window start is not in this check's scope. The window is a
                # rolling 24 hours, and slots_for expands a row across whole days, so without this
                # a row that runs from 00:00 would contribute slots from before the window. On 31
                # Dec, when the window still began at 08:00, that was 37 of the 45 reported
                # misses, and the one real item - a row rejected with a 422 because its workflow
                # no longer accepts the input it sends - was invisible inside them.
                if slot > now or slot < row_floor or slot < since:
                    continue
                hit = None
                # The Worker skips a row when its workflow already has a run in progress
                # (skip reason already_running), so a run created before the slot and
                # still running at it IS this row's work being done - not a miss. That is
                # the Worker's own rule and the checker has to agree with it, or every
                # legitimate skip reads as an alarm: on 28 Dec it reported term-fast,
                # term-intraday and contrib-live missing when a live run covered each slot.
                #
                # The exception is a handover row (dispatchWhileRunning): it asks for its
                # own run, so an earlier live run does not satisfy it. tape 12:50 is the
                # case that matters - the 09:05 run dies at 14:35 and the 12:50 run is
                # what carries the tape to the close.
                live_run_counts = not (len(row) > 7 and row[7])
                for r in runs:
                    if slot <= r["created"] <= slot + tol:
                        hit = r
                        break
                    # A run covers the slot if it was ALIVE AT IT, not only if it is alive
                    # now: the check usually runs after the loops have finished, so asking
                    # for status == in_progress at check time counted every correct skip as a
                    # miss. On 31 Dec that was 39 of 40 - the 11:30 contrib-live run ended
                    # 15:40:47, the 11:30 gex run 15:45:04, the 12:55 term-intraday run
                    # 15:58:05 and oirec #3 15:26:51, each covering its own later slots.
                    if live_run_counts and covers_slot(r, slot):
                        hit = r
                        suppressed[0] += 1
                        print(f"{slot.strftime('%H:%M')} satisfied by the "
                              f"{r['created'].astimezone(IST).strftime('%H:%M')} run, alive until "
                              f"{r['updated'].astimezone(IST).strftime('%H:%M')}")
                        break
                # A row repointed to another repo mid-window still fired that day, just in
                # the other repo. Without this, every repoint day reads as a dozen misses for
                # the session before it: on 29 Dec the morning check would have reported the
                # whole of Mon 28 Dec missing for the eighteen rows repointed the night
                # before. The run is the row's intent either way; it says which repo it was
                # found in, so a stray cron left in the old repo stays visible.
                other_unreadable = []
                if hit is not None and never_started(hit, now):
                    # A second run of the same workflow waits in its own concurrency
                    # group (cancel-in-progress: false) while the first one is still
                    # covering the session - six of those were pending on 29 Dec and
                    # every one of them was being served. So a pending run is only a
                    # finding when NOTHING of that workflow is running: then the slot
                    # has a run and no worker, which is the failure this looks for.
                    cover = [o for o in runs
                             if o is not hit and o.get("status") == "in_progress"]
                    if cover:
                        print(f"{slot.strftime('%H:%M')} satisfied by the "
                              f"{cover[0]['created'].astimezone(IST).strftime('%H:%M')} "
                              f"run still in progress")
                    else:
                        qslots.setdefault(f"{repo_key}/{wf}", []).append(
                            (slot, hit["created"], hit["status"], hit["id"]))
                        continue
                if hit is None and slot < MIGRATED_AT:
                    # Only a repo that HAS this workflow file can have served the slot. A
                    # row whose name exists in neither repo did not exist before the table
                    # moved, so a pre-migration slot had nothing to fire: not a miss, not a
                    # gap. On 30 Dec the fallback asked the private repo about oirec.yml,
                    # mcx-quote.yml, contrib-live.yml, option-premium-refresh.yml and
                    # term-intraday.yml, which have never existed there, got 403 for each
                    # and turned the whole check BLIND (main, 09:29).
                    others = [k for k in REPOS if k != repo_key and has_file(k, wf)]
                    if not others:
                        continue
                    for other_key in others:
                        okey = (other_key, wf)
                        if okey not in cache:
                            cache[okey] = runs_since(other_key, wf, since)
                        other = cache[okey]
                        if not isinstance(other, list):
                            other_unreadable.append(
                                (other_key, (other or {}).get("error") if isinstance(other, dict)
                                 else "no token in " + TOKEN_ENV.get(other_key, "an undeclared env var")))
                            continue
                        for r in other:
                            if slot <= r["created"] <= slot + tol or (
                                    live_run_counts and covers_slot(r, slot)):
                                hit = r
                                print(f"{slot.strftime('%H:%M')} found in "
                                      f"{REPOS[other_key]}, not in {REPOS[repo_key]}: "
                                      f"the row moved repos inside this window")
                                break
                        if hit is not None:
                            break
                if hit is None and other_unreadable:
                    # Not judged, not called a miss: the row points at one repo and the
                    # slot may have been served by the other, which cannot be read. An
                    # alarm invented here is the failure mode this whole patch is about.
                    nj.setdefault(f"{repo_key}/{wf}", []).append(slot)
                    nj_unreadable[f"{repo_key}/{wf}"] = other_unreadable
                    continue
                if hit is None:
                    # The Worker's second skip rule (body: recent_success): a row is skipped when
                    # its workflow's last run SUCCEEDED within the row's own coverWindowMin. The
                    # checker modelled already_running and not this, so on 31 Dec both remaining
                    # "misses" were correct skips - oi-weekly 16:10 behind a 15:47 success 22
                    # minutes earlier (window 120), oi-chain 30 Dec 20:00 behind a 19:30 success
                    # (window 60). Any new skip rule the Worker grows has to be taught here too.
                    #
                    # A row whose snapshot carries no window is treated as zero - no
                    # suppression - so a missing field fails towards reporting, not silence.
                    win = row[10] if len(row) > 10 and isinstance(row[10], (int, float)) else 0
                    if win > 0:
                        recent = [r for r in runs
                                  if r.get("conclusion") == "success"
                                  and r["created"] <= slot
                                  and (slot - r["created"]).total_seconds() < win * 60]
                        if recent:
                            best = max(recent, key=lambda r: r["created"])
                            age = int((slot - best["created"]).total_seconds() // 60)
                            suppressed[0] += 1
                            sup_detail.append(
                                f"{repo_key}/{wf} {slot.strftime('%a %d %b %H:%M')}: suppressed, "
                                f"success {age} min old, window {win} min")
                            continue
                    missing.append({"repo": repo_key, "workflow": wf,
                                    "slot": slot.strftime("%a %d %b %H:%M IST")})

    # Say which rows the fallback did not even ask about, and why: no file in that repo.
    # A log line, not an alarm - the slot WAS judged, in the repo that owns the row.
    if absent_pairs:
        names = sorted({wf for _, wf in absent_pairs})
        where = ", ".join(sorted({REPOS[k] for k, _ in absent_pairs}))
        print(f"{len(names)} workflow(s) have no file in {where}, so a pre-migration slot cannot "
              f"have run there and was judged in its own repo only: " + ", ".join(names[:6])
              + (f" (+{len(names) - 6} more)" if len(names) > 6 else ""))

    # One line per workflow for the slots that could not be judged, not one per slot:
    # deliv-backfill alone is 96 slots a day.
    # A slot the row's own repo did not fire, which the OTHER repo may have served and
    # could not be read: the same unreadable-repo alarm, counted, never a quiet skip.
    for k, slots in sorted(nj.items()):
        for other_key, err in nj_unreadable.get(k, []):
            note_blind_slots(blind_repos, other_key, k.split("/", 1)[1], err, slots, now)

    # Collapse per workflow so a dead Worker reads as one line, not 174.
    by_wf = {}
    for m in missing:
        k = f"{m['repo']}/{m['workflow']}"
        by_wf.setdefault(k, []).append(m["slot"])

    receipts, receipt_comments = dispatch_receipts(since, now)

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

    # Which deploy was judged, on every run - not only when something is missing. A stale
    # table is invisible on a quiet morning, which is exactly when it goes stale, and an
    # alarm run is the one where you most need to know which table judged it.
    judged_line = (f"schedule judged: {ROWS_COUNT} rows from {ROWS_SOURCE} "
                   f"(body {ROWS_SHA[:12]})")
    # The alarm-level blind state: a row homed in a repo that cannot be read, or a slot
    # inside HISTORY_HOURS that cannot be judged. Older unjudged slots are history and
    # get the quiet line at the end instead.
    blind_alarm = {rk: b for rk, b in blind_repos.items() if b["home_rows"] or b["recent"]}
    lines = [judged_line]
    for rk in sorted(blind_alarm):
        b = blind_alarm[rk]
        parts = []
        if b["home_rows"]:
            parts.append(f"{len(b['home_rows'])} row(s) homed there, every slot unjudged")
        if b["recent"]:
            parts.append(f"{len(b['recent'])} slot(s) inside {HISTORY_HOURS} h unjudged")
        lines.append(f"REPO UNREADABLE: {b['repo']} could not be read ({b['error']}) - "
                     + "; ".join(parts))
        names = sorted(b["home_rows"] | b["fallback"])
        shown = ", ".join(names[:6]) + (f" (+{len(names) - 6} more)" if len(names) > 6 else "")
        if shown:
            lines.append(f"- affected rows: {shown}")
        if b["recent"]:
            rec = sorted(b["recent"])
            lines.append("- unjudged inside the window: " + ", ".join(rec[:4])
                         + (f" (+{len(rec) - 4} more)" if len(rec) > 4 else ""))
    if blind_alarm:
        lines.append("this is an alarm, not a quiet day: a slot in that repo may have fired and "
                     "nothing here can confirm it. The STATUS line says BLIND on every run until "
                     "it can be read; the message repeats only when a new slot falls in.")
    for rk in sorted(blind_repos):
        b = blind_repos[rk]
        if rk in blind_alarm or not b["old"]:
            continue
        lines.append(f"not judged (history): {len(b['old'])} slot(s) older than {HISTORY_HOURS} h "
                     f"in {b['repo']} - before the rows moved to ci, no current row is homed "
                     f"there, so this is not alarmed and needs no one")
    if by_wf:
        lines.append(f"dispatcher health (run level): {len(missing)} expected start(s) did not fire, "
                     f"{suppressed[0]} slot(s) suppressed by design (a run was alive at the slot)")
        for k in sorted(by_wf):
            slots = by_wf[k]
            shown = ", ".join(slots[:4]) + (f" (+{len(slots) - 4} more)" if len(slots) > 4 else "")
            hit = [r for r in receipts if k.endswith("/" + r["workflow"])]
            mark = (" [dispatcher reported %s at %s]" % (hit[0]["status"], hit[0]["due"])) if hit else ""
            lines.append(f"- {k}: {len(slots)} missing - {shown}{mark}")
        lines.append(f"window: {since.strftime('%a %d %b %H:%M IST')} to {now.strftime('%a %d %b %H:%M IST')}")
        for d in sup_detail:
            lines.append("- " + d)
        lines.append("a missing start means the row did not fire: the Worker, its token, or that row.")

    if receipt_comments < 0:
        lines.append("dispatcher receipts: issue #%d could not be read this run - a rejected "
                     "dispatch would be invisible, not absent" % RECEIPT_ISSUE)
    elif receipts:
        lines.append("dispatcher receipts: %d rejected dispatch(es) on issue #%d in the window "
                     "- the attempt happened, GitHub refused it" % (len(receipts), RECEIPT_ISSUE))
        for r in receipts[:6]:
            lines.append("- %s due %s: status %s" % (r["workflow"], r["due"], r["status"]))
        if len(receipts) > 6:
            lines.append("  (+%d more)" % (len(receipts) - 6))
    elif receipt_comments:
        lines.append("dispatcher receipts: %d comment(s) on issue #%d in the window, none "
                     "parseable as a receipt - the format changed, read them by hand"
                     % (receipt_comments, RECEIPT_ISSUE))
    else:
        # Say it, do not imply it. A quiet receipts issue means no dispatch was
        # REFUSED and recorded; a dispatch that failed before the request left the
        # Worker writes nothing yet, so this line is not a clean bill for the window.
        lines.append("dispatcher receipts: none on issue #%d in the window (a dispatch that "
                     "failed before the request was made still writes nothing)" % RECEIPT_ISSUE)

    if qslots:
        total_q = sum(len(v) for v in qslots.values())
        lines.append(f"dispatcher health (started): {total_q} run(s) created but never "
                     f"started - queued more than 10 min with nothing of that workflow running")
        for k in sorted(qslots):
            for slot, created, status, rid in qslots[k][:3]:
                lines.append(f"- {k}: {slot.strftime('%H:%M')} slot, run {rid} created "
                             f"{created.astimezone(IST).strftime('%H:%M')} and still {status}")
        lines.append("a queued run is not a start: the row fired, the job never ran.")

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

    # Both halves are always reported, each with its own line. The old shape printed the
    # liveness section only when the run-level count was clean, so on 31 Dec a red alarm said
    # nothing at all about whether the tape recorder was alive - and the tape being alive is the
    # thing you want to know on a bad morning. The exit code was already the worse of the two.
    span = f"{since.strftime('%a %d %b %H:%M IST')} to {now.strftime('%a %d %b %H:%M IST')}"
    if not by_wf and not qslots and not a.liveness_only and not closed:
        lines.append(f"dispatcher health ok: every expected start fired in the window {span}"
                     f" ({suppressed[0]} slot(s) suppressed by design)")
        for d in sup_detail:
            lines.append("- " + d)
    if closed:
        if closed not in lines:
            lines.append(closed)
    elif not stalled and not blind:
        lines.append(f"pipeline liveness ok at {now.strftime('%H:%M IST')}: every session branch "
                     f"that should be moving is moving")

    if cal_warn:
        lines.append("holiday calendar: " + "; ".join(cal_warn))

    if untested:
        lines.append("not checked: " + "; ".join(untested))

    loud = bool(by_wf or qslots or stalled or blind or cal_warn or blind_alarm or receipts)
    if blind_alarm or blind:
        verdict = f"STATUS BLIND at {now.strftime('%a %d %b %H:%M IST')}: part of the schedule could not be judged"
    elif loud:
        verdict = f"STATUS ALARM at {now.strftime('%a %d %b %H:%M IST')}"
    else:
        verdict = f"STATUS OK at {now.strftime('%a %d %b %H:%M IST')}"
    lines.append(verdict)
    text = "\n".join(lines) if lines else f"nothing to check at {now.strftime('%a %d %b %H:%M IST')}"
    if a.json:
        print(json.dumps({"ok": not by_wf and not stalled and not blind and not cal_warn
                                and not blind_alarm,
                          "status": ("BLIND" if (blind_alarm or blind) else
                                     ("ALARM" if alarm else "OK")),
                          "repo_unreadable": [{"repo": b["repo"], "error": b["error"],
                                               "alarm": rk in blind_alarm,
                                               "home_rows": sorted(b["home_rows"]),
                                               "recent_slots": sorted(b["recent"]),
                                               "history_slots": sorted(b["old"])}
                                              for rk, b in sorted(blind_repos.items())],
                          "missing": missing,
                          "calendar": cal_warn,
                          "not_started": [{"workflow": k, "slot": v[0][0].isoformat(),
                                           "run": v[0][3], "status": v[0][2]}
                                          for k, v in sorted(qslots.items())],
                          "stalled": stalled, "blind": blind, "untested": untested,
                          "window_from": since.isoformat(), "window_to": now.isoformat()}, indent=1))
    else:
        print(text)

    # Only shout when something is actually missing: a daily "all ok" is noise the
    # user learns to ignore, and then the one that matters goes unread.
    token = os.environ.get("TELEGRAM_TOKEN", "")
    alarm = bool(by_wf or qslots or stalled or blind or cal_warn or blind_alarm or receipts)
    # The same alarm inside the dedupe window is not news: a dead Worker would
    # otherwise send one of these every half hour until someone reads it.
    fingerprint = json.dumps({
        "missing": sorted(f"{m['repo']}/{m['workflow']}@{m['slot']}" if isinstance(m, dict) else str(m)
                          for m in missing),
        "stalled": sorted(str(s.get("branch") if isinstance(s, dict) else s) for s in stalled),
        "blind": sorted(str(b.get("branch") if isinstance(b, dict) else b) for b in blind),
        "calendar": sorted(str(c) for c in cal_warn),
    }, sort_keys=True)
    # An unreadable repo is deduped on the SET of slots it cannot judge, not on the run
    # (main, 30 Dec 06:01). The same set is not news twice: the STATUS line still prints
    # BLIND every run, so nothing is hidden, but he is not the retry loop. A slot that
    # newly falls into the set messages immediately. Slots ageing out of the
    # HISTORY_HOURS window shrink the set and must not message: that is why the test is
    # "is anything new" and not "is the set different".
    blind_key = sorted([f"{rk}|home|{wf}" for rk, b in blind_repos.items() for wf in b["home_rows"]]
                       + [f"{rk}|slot|{k}" for rk, b in blind_repos.items() for k in b["recent"]])
    repeated = False
    if alarm and a.dedupe_file:
        try:
            with open(a.dedupe_file, encoding="utf-8") as fh:
                last = json.load(fh)
            if blind_key:
                seen = set(last.get("blind_set") or [])
                if seen and set(blind_key) <= seen:
                    repeated = True
                    print("same unjudged set as the last message: not repeated "
                          "(the STATUS line still says BLIND)")
                elif seen:
                    print("a slot that was not unjudged before is unjudged now: sending")
            elif last.get("fingerprint") == fingerprint:
                age_min = (now - dt.datetime.fromisoformat(last["at"])).total_seconds() / 60.0
                if age_min < a.dedupe_minutes:
                    repeated = True
                    print(f"same alarm {age_min:.0f} min ago: not repeated "
                          f"(quiet for {a.dedupe_minutes} min)")
        except Exception:
            pass          # no state yet, or unreadable: send, it is the safe direction

    # He asked on 1 Jan 2027, after a 311-miss dump reached his chat: stop sending
    # the whole thing. One line, only when something is broken and needs him - what
    # broke and that it is being handled. The row-by-row report still exists: it is
    # printed above, it is in the run log, and it is written into the dedupe file as
    # "detail" for whoever acts on it. The alarm is not quieter, it is aimed.
    if blind_alarm or blind:
        short = ("zommaedge: the schedule check cannot see part of the table right now "
                 "- being handled.")
    elif by_wf:
        names = sorted(by_wf)
        if len(names) == 1:
            short = (f"zommaedge: {names[0].split('/')[-1]} did not start on schedule "
                     "- being handled.")
        else:
            total = sum(len(v) for v in by_wf.values())
            short = (f"zommaedge: {total} scheduled starts missed across {len(names)} jobs "
                     "- being handled.")
    elif qslots:
        short = (f"zommaedge: {len(qslots)} scheduled job(s) did not start when they were "
                 "due - being handled.")
    elif stalled:
        short = ("zommaedge: " + ", ".join(sorted(str(s.get("branch") if isinstance(s, dict)
                                                     else s) for s in stalled))
                 + " stopped moving - being handled.")
    elif cal_warn:
        short = "zommaedge: the holiday calendar needs a look - being handled."
    else:
        short = "zommaedge: the schedule check raised an alarm - being handled."

    if alarm and token and not a.no_telegram and not repeated:
        body = urllib.parse.urlencode({"chat_id": TELEGRAM_CHAT, "text": short,
                                       "disable_web_page_preview": "true"}).encode()
        try:
            urllib.request.urlopen(
                urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=body),
                timeout=30)
            if a.dedupe_file:
                os.makedirs(os.path.dirname(a.dedupe_file) or ".", exist_ok=True)
                with open(a.dedupe_file, "w", encoding="utf-8") as fh:
                    json.dump({"fingerprint": fingerprint, "at": now.isoformat(),
                               "blind_set": blind_key, "detail": text}, fh)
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
