import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { compareReports, notValidText, reportCompatibility } from './capacity-core.js';
import { judgePrefetch, judgementText, mergeCells, requiredWorkloads } from './capacity-prefetch.js';

// make bench-compare: one or more capacity reports against a reference report, cell by cell,
// with the cells above the margin flagged (SOP 0006). The reports must have the same conditions
// (issue #14). Otherwise the comparison is inconclusive and gives no verdict. MODE=profile
// compares two profiles: the fields that VARY names can differ, and only the hard flags show
// (errors and a failed recovery). A flag of a measurement can make a metric of its cell not
// valid (flagRules). Such a metric gets no verdict, and its cell shows NOT VALID with the
// reasons. The exit status is 1 when a cell is flagged (in MODE=profile, with a hard flag), a
// report is not complete, or the comparison is inconclusive. Without MODE=profile, it is also 1
// when a rate or a CPU time for each event is not valid. MODE=prefetch applies the rules of RFC 0069,
// question 8, to the prefetch workloads of all named reports, in the order of their runs, and exits
// with 1 when they give no decision.
const { values } = parseArgs({ args: process.argv.slice(2), options: {
  reference: { type: 'string' }, report: { type: 'string' }, margin: { type: 'string', default: '25' }, all: { type: 'boolean', default: false },
  mode: { type: 'string', default: 'regression' }, vary: { type: 'string' },
} });
if (!values.reference || !values.report) throw new Error('--reference and --report name the report files');
const margin = Number(values.margin);
if (!Number.isFinite(margin) || margin < 1 || margin > 100) throw new Error('margin must be a percentage between 1 and 100');
if (!['regression', 'profile', 'prefetch'].includes(values.mode)) throw new Error('mode must be regression, profile or prefetch');
const profile = values.mode === 'profile', prefetch = values.mode === 'prefetch';
const vary = values.vary ? values.vary.split(',') : [];
if (vary.length && !profile) throw new Error('VARY needs MODE=profile: a regression check compares only reports with the same conditions');
const files = [values.reference, ...values.report.split(',')];
const sources = files.map(file => JSON.parse(readFileSync(file, 'utf8')));
let failed = false;
files.forEach((file, index) =>
{
  const source = sources[index];
  console.log(`${index ? `report ${index}` : 'reference'} ${file}: ${source.profile ?? 'unknown profile'}, ${source.measurements?.length ?? 0} measurements, ${source.config?.repetitions ?? '?'} repetitions, ${source.config?.seconds ?? '?'} s windows, started ${source.started_at ?? 'unknown'}, ${source.status ?? 'unknown status'}`);
  if (source.status !== 'complete')
  {
    console.log(`${file} is not a complete run: ${source.error?.split('\n')[0] ?? source.status}`);
    failed = true;
  }
});
// The paced prefetch workload needs the jobs, and the others run without them.
const compatibility = reportCompatibility(sources[0], sources.slice(1), prefetch ? ['jobs'] : vary);
for (const reason of compatibility.varied) console.log(`varied on purpose: ${reason}`);
if (!compatibility.compatible)
{
  for (const reason of compatibility.reasons) console.log(`not the same conditions: ${reason}`);
  console.log(`inconclusive: the conditions of the reports differ or are not known, so there is no ${prefetch ? 'decision' : profile ? 'profile comparison' : 'regression verdict'}`);
  process.exitCode = 1;
}
else if (prefetch)
{
  const judged = judgePrefetch(mergeCells(sources.filter(source => source.status === 'complete').map(source => source.measurements.filter(row => row.kind === 'prefetch'))), requiredWorkloads());
  for (const line of judgementText(judged)) console.log(line);
  if (!judged.decision) process.exitCode = 1;
}
else
{
  const result = compareReports(sources[0], sources.slice(1), margin / 100);
  const number = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
  const list = (reports, field, digits = 0) => reports.map(report => report ? number(report[field], digits) : '-').join(', ');
  const percent = value => value === null || value === undefined ? '' : ` (${value > 0 ? '+' : ''}${Math.round(value * 100)}%)`;
  const detail = cell =>
  {
    if (cell.kind === 'recovery') return `recovered=${cell.reports.filter(Boolean).every(report => report.recovered)} recovery ${number(cell.reference?.recovery_ms)} -> ${list(cell.reports, 'recovery_ms')} ms`;
    const changes = (field, change) => cell.reports.map(report => report ? `${number(report[field], field === 'rate' ? 1 : 0)}${percent(report[change])}` : '-').join(', ');
    return `rate ${number(cell.reference?.rate, 1)} -> ${changes('rate', 'rate_change')} cpu/event ${number(cell.reference?.cpu_usec_per_event)} -> ${changes('cpu_usec_per_event', 'cpu_change')} us p95 ${number(cell.reference?.p95_ms, 2)} -> ${list(cell.reports, 'p95_ms', 2)} ms p99 ${number(cell.reference?.p99_ms, 2)} -> ${list(cell.reports, 'p99_ms', 2)} ms errors ${number(cell.reference?.errors)} -> ${list(cell.reports, 'errors')}`;
  };
  const only = { reference: [], report: [] };
  for (const cell of result.cells)
  {
    const name = `${cell.workload} ${cell.variant} writers=${cell.writers}${cell.plans_only ? ' (plans only)' : ''}`;
    const matched = cell.reference && cell.reports.some(Boolean);
    if (!cell.reference) only.report.push(name);
    else if (!matched) only.reference.push(name);
    // A profile comparison prints each cell, and flags only the hard evidence.
    const flags = profile ? cell.hard : cell.flags;
    // A cell with a judged metric that is not valid is not clean, so it prints without ALL=1.
    if (!flags.length && !cell.not_valid.length && (!matched || !(values.all || profile))) continue;
    const notValid = notValidText(cell);
    console.log(`${name}: ${detail(cell)}${flags.length ? ` FLAGS: ${flags.join('; ')}` : ''}${notValid ? ` NOT VALID: ${notValid}` : ''}`);
  }
  const compared = result.cells.filter(cell => cell.reference && cell.reports.some(Boolean)).length;
  const notValid = `${result.not_valid.length} with a rate or a cpu/event that is not valid`;
  console.log(profile ? `${compared} cells compared as profiles, with no regression verdict, ${result.hard.length} with hard flags, ${notValid}` : `${compared} cells compared at a ${margin} % margin, ${result.flagged.length} flagged, ${notValid}`);
  if (only.report.length) console.log(`${only.report.length} cells not in the reference: ${only.report.join(', ')}`);
  // A quick run leaves out cells on purpose, such as 2 writers and the largest seeds, so only
  // their count is shown unless ALL=1.
  if (only.reference.length) console.log(`${only.reference.length} cells not in the reports${values.all ? `: ${only.reference.join(', ')}` : ' (ALL=1 lists them)'}`);
  // One rerun of the flagged workloads tells noise from a regression (SOP 0006).
  if (!profile && result.flagged.length && files.length === 2)
  {
    const workloads = [...new Set(result.flagged.map(cell => cell.workload))];
    const rerun = values.report.replace(/(\.json)?$/, '-rerun$1');
    console.log(`rerun the flagged workloads once:\n  make bench PROFILE=${sources[1].profile ?? 'quick'} ONLY=${workloads.join(',')} OUTPUT=${rerun}\n  make bench-compare REFERENCE=${values.reference} REPORT=${values.report},${rerun}`);
  }
  // A second report in the same comparison does not make a metric valid (SOP 0006, step 6).
  if (!profile && result.not_valid.length) console.log(`no verdict for the metrics that are not valid: remove the cause, run these workloads again, and compare the new report alone (a flag in the reference needs a new reference):\n  ONLY=${[...new Set(result.not_valid.map(cell => cell.workload))].join(',')}`);
  if ((profile ? result.hard : [...result.flagged, ...result.not_valid]).length) process.exitCode = 1;
}
if (failed) process.exitCode = 1;
