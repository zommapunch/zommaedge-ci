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
  };
});

const doc = {
  generated_from: file.split('/').pop(),
  generated_at: new Date().toISOString(),
  body_sha256: crypto.createHash('sha256').update(src).digest('hex'),
  row_count: rows.length,
  rows: rows,
};
process.stdout.write(JSON.stringify(doc, null, 1) + '\n');
