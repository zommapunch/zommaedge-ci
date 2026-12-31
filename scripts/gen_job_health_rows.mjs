#!/usr/bin/env node
// Regenerate scripts/job_health_rows.json from a dispatcher Worker body.
//
//   node gen_job_health_rows.mjs ../worker.next35.js > scripts/job_health_rows.json
//
// The Worker's DUE table is the only schedule that exists. This reads the same
// file that was deployed and writes the table the health check compares against,
// so the check cannot drift from the schedule by being hand-edited.
//
// It records the sha256 of the body it read. job_health.py prints that sha, so a
// reader can tell which deploy the check is judging.
import fs from 'node:fs';
import crypto from 'node:crypto';

const file = process.argv[2];
if (!file) {
  console.error('usage: gen_job_health_rows.mjs <worker body .js>');
  process.exit(2);
}
const src = fs.readFileSync(file, 'utf8');
const i = src.indexOf('const DUE = [');
const j = src.indexOf('\n];', i);
if (i < 0 || j < 0) {
  console.error('no `const DUE = [` table found in ' + file);
  process.exit(2);
}
// The table is a JS object literal (unquoted keys, trailing comments), not JSON.
const DUE = new Function('return ' + src.slice(i + 'const DUE = '.length, j + 2))();

// A row that was not in the previous snapshot is new today, and judging it over a window that
// starts before it existed reports its absence as a miss: on 31 Dec, when the window became a
// rolling 24 hours, world-feed alone contributed 189 fake misses for hours in which its row did
// not exist. So every row carries first_seen, carried forward from the previous snapshot when the
// row was already there and stamped now when it is new. job_health judges each row from that
// instant, never from before it was deployed.
const prevFile = process.argv[3];
const prevRows = [];
let prevGeneratedAt = null;
if (prevFile && fs.existsSync(prevFile)) {
  try {
    const p = JSON.parse(fs.readFileSync(prevFile, 'utf8'));
    for (const r of (p.rows || [])) prevRows.push(r);
    prevGeneratedAt = p.generated_at || null;
  } catch (e) {
    console.error('previous snapshot unreadable (' + e.message + '): treating every row as new');
  }
}
const rowKey = (r) => [r.repo, r.workflow, r.ist, r.every, r.until, r.dow, (r.dows || []).join(','), r.dom].join('|');
const nowIso = new Date().toISOString();
const seenBefore = new Map();
for (const r of prevRows) {
  const k = rowKey(r);
  if (!seenBefore.has(k)) {
    // A snapshot written before first_seen existed still tells us the row was deployed by then,
    // so its own generated_at is the floor for that row - not today's date, which would hide
    // yesterday's real misses, and not now, which would judge it over hours it did not exist.
    seenBefore.set(k, r.first_seen || prevGeneratedAt || null);
  }
}

const rows = DUE.map((r) => {
  const repo = String(r.repo || '');
  return {
    repo: repo,
    repo_key: repo.split('/').pop(),
    workflow: r.workflow,
    ist: r.ist,
    every: r.every ?? null,
    until: r.until ?? null,
    dow: r.dow ?? null,
    dows: r.dows ?? null,
    // dom: the day of the month a monthly row fires on (scan-yahoo-splits-ath 1st,
    // scan-yahoo-fund-hist 2nd). The deployed table carries it; a generator that drops
    // it turns a monthly row into an every-weekday row, and the check then reports it
    // missing every morning that is not that day.
    dom: r.dom ?? null,
    prev: r.prevDay === true,
    handover: r.dispatchWhileRunning === true,
    always: r.always === true,
    // coverWindowMin: the Worker skips a row when its workflow's last run SUCCEEDED within
    // this many minutes (body: recent_success). A generator that drops it leaves the checker
    // unable to model that rule, and every correct suppression reads as a miss - on 31 Dec
    // that was oi-weekly 16:10 (window 120) and oi-chain 30 Dec 20:00 (window 60).
    coverWindowMin: (typeof r.coverWindowMin === 'number' ? r.coverWindowMin : null),
  };
}).map((r) => {
  const k = rowKey(r);
  const carried = seenBefore.get(k);
  // A previous snapshot written before first_seen existed has no stamp for the row, so the row is
  // treated as new rather than judged back to the start of the window: one quiet window is better
  // than a burst of misses for hours the row did not exist.
  return Object.assign({ first_seen: carried || nowIso }, r);
});

const doc = {
  generated_from: file.split('/').pop(),
  generated_at: new Date().toISOString(),
  body_sha256: crypto.createHash('sha256').update(src).digest('hex'),
  row_count: rows.length,
  rows: rows,
};
process.stdout.write(JSON.stringify(doc, null, 1) + '\n');
