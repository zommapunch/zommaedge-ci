# zommaedge-ci

The public runner repo for the zommaedge site. Every workflow here is started by the
Cloudflare dispatcher Worker, not by a cron in the file itself. The two holiday calendars
and scripts/job_health.py live here as well, because an alarm that sits inside the repo it
guards is not an alarm.

## The schedule is not in this repo

The dispatcher's due table is maintained privately, in the ops notes kept outside this repo.
Nothing here describes how it is exported or redeployed, and nothing here should.

A failed dispatch is relayed through guard-alarm.yml. If the relay itself fails it opens an
issue here, so a silent scheduler is visible without anyone watching for it.

## scripts/job_health.py mirrors that table

scripts/job_health.py keeps its own list of expected starts so it can judge the run history.
Keep the two in step. A slot in that list which the Worker does not have is not a missing
job, it is a missing row, and it reads as a miss on every check whose window covers that
day - which is how a Mon-Sat entry for fund-daily.yml produced a false "missing" line every
Saturday until it was corrected to Mon-Fri on 26 Dec 2026.
