# zommaedge-ci

The public runner repo for the zommaedge site. Every workflow here is started by the
Cloudflare dispatcher Worker, not by a cron in the file itself. The two holiday calendars
and scripts/job_health.py live here as well, because an alarm that sits inside the repo it
guards is not an alarm.

## The schedule is not in this repo

The dispatcher's due table - which workflow starts at which IST minute, on which weekdays,
with which inputs - exists only inside the deployed Worker script zommaedge-dispatcher in
Cloudflare. No file in this repo, and none in zommapunch/zommaedge, holds a copy.

That means a from-scratch redeploy of the Worker from anything written down loses all 75
rows at once: every scheduled job on the site stops, and the only symptom is files quietly
going a session stale. Export the live table before touching the Worker:

    CF_TOKEN=...   # vault: "Cloudflare API token (zommaedge dispatcher)"
    ACCOUNT=f1ea5b541b6457713ea5232247b0a5b7
    curl -s -H "Authorization: Bearer $CF_TOKEN" \
      "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/scripts/zommaedge-dispatcher" \
      -o dispatcher.multipart
    sed -n '/^\/\/ zommaedge dispatcher/,$p' dispatcher.multipart | sed '$d' > dispatcher.js

The API answers with a multipart body: the script is the worker.js part, so the two sed
calls drop the wrapper and leave the whole scheduler - the DUE table and the code that reads
it. That file is what has to go back up. Read it back after any deploy and check the row
count and a couple of rows before trusting it.

A redeploy also needs settings that are in no repo either:

- cron trigger */5 * * * *
- the GH_TOKEN secret binding, a token with Actions write on this repo and on
  zommapunch/zommaedge
- compatibility date 2026-12-01

The alarm path does not depend on a Telegram binding: the Worker relays a failed dispatch
through guard-alarm.yml, which holds the Telegram token as a repo secret, and opens an
issue here if that relay fails too.

## scripts/job_health.py mirrors that table

scripts/job_health.py keeps its own list of expected starts so it can judge the run history.
Keep the two in step. A slot in that list which the Worker does not have is not a missing
job, it is a missing row, and it reads as a miss on every check whose window covers that
day - which is how a Mon-Sat entry for fund-daily.yml produced a false "missing" line every
Saturday until it was corrected to Mon-Fri on 26 Dec 2026.
