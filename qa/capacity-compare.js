import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { compareReports } from './capacity-core.js';

// make bench-compare: one or more capacity reports against a reference report, cell by cell,
// with the cells above the margin flagged (SOP 0006). The exit status is 1 when a cell is
// flagged or a report is not complete.
const { values } = parseArgs({ args: process.argv.slice(2), options: {
  reference: { type: 'string' }, report: { type: 'string' }, margin: { type: 'string', default: '25' }, all: { type: 'boolean', default: false },
} });
if (!values.reference || !values.report) throw new Error('--reference and --report name the report files');
const margin = Number(values.margin);
if (!Number.isFinite(margin) || margin < 1 || margin > 100) throw new Error('margin must be a percentage between 1 and 100');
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
const result = compareReports(sources[0], sources.slice(1), margin / 100);
const number = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
const list = (reports, field, digits = 0) => reports.map(report => report ? number(report[field], digits) : '-').join(', ');
const percent = value => value === null || value === undefined ? '' : ` (${value > 0 ? '+' : ''}${Math.round(value * 100)}%)`;
const detail = cell =>
{
  if (cell.kind === 'recovery') return `recovered=${cell.reports.filter(Boolean).every(report => report.recovered)} recovery ${number(cell.reference?.recovery_ms)} -> ${list(cell.reports, 'recovery_ms')} ms`;
  const changes = (field, change) => cell.reports.map(report => report ? `${number(report[field], field === 'rate' ? 1 : 0)}${percent(report[change])}` : '-').join(', ');
  return `rate ${number(cell.reference?.rate, 1)} -> ${changes('rate', 'rate_change')} cpu/event ${number(cell.reference?.cpu_usec_per_event)} -> ${changes('cpu_usec_per_event', 'cpu_change')} us p95 ${number(cell.reference?.p95_ms, 2)} -> ${list(cell.reports, 'p95_ms', 2)} ms`;
};
const only = { reference: [], report: [] };
for (const cell of result.cells)
{
  const name = `${cell.workload} ${cell.variant} writers=${cell.writers}${cell.plans_only ? ' (plans only)' : ''}`;
  const matched = cell.reference && cell.reports.some(Boolean);
  if (!cell.reference) only.report.push(name);
  else if (!matched) only.reference.push(name);
  if (!cell.flags.length && (!matched || !values.all)) continue;
  console.log(`${name}: ${detail(cell)}${cell.flags.length ? ` FLAGS: ${cell.flags.join('; ')}` : ''}`);
}
const compared = result.cells.filter(cell => cell.reference && cell.reports.some(Boolean)).length;
console.log(`${compared} cells compared at a ${margin} % margin, ${result.flagged.length} flagged`);
if (only.report.length) console.log(`${only.report.length} cells not in the reference: ${only.report.join(', ')}`);
// A quick run leaves out cells on purpose, such as 2 writers and the largest seeds, so only
// their count is shown unless ALL=1.
if (only.reference.length) console.log(`${only.reference.length} cells not in the reports${values.all ? `: ${only.reference.join(', ')}` : ' (ALL=1 lists them)'}`);
// One rerun of the flagged workloads tells noise from a regression (SOP 0006).
if (result.flagged.length && files.length === 2)
{
  const workloads = [...new Set(result.flagged.map(cell => cell.workload))];
  const rerun = values.report.replace(/(\.json)?$/, '-rerun$1');
  console.log(`rerun the flagged workloads once:\n  make bench PROFILE=${sources[1].profile ?? 'quick'} ONLY=${workloads.join(',')} OUTPUT=${rerun}\n  make bench-compare REFERENCE=${values.reference} REPORT=${values.report},${rerun}`);
}
if (result.flagged.length || failed) process.exitCode = 1;
