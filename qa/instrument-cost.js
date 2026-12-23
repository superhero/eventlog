// The rules of the instrument cost (RFC 0072, "Limit and outcomes"), as pure functions, so a
// test proves each limit with synthetic input (SOP 0021, step 7). The steps instrument-idle and
// instrument-busy of qa/microbench.js use them.

// The materiality limit: 1,000 µs for each read, in both units. The control band: the p25 and
// the p75 of the control difference from -500 to +500 µs for each read.
export const LIMIT_US = 1000;
export const CONTROL_BAND_US = 500;
// The states of a row, in the order of the balanced design, and the collectors in the order
// of SOP 0019.
export const STATES = ['none', 'control', 'host', 'sql', 'exec', 'span'];
export const COLLECTORS = ['host', 'sql', 'exec'];
// The outcomes of each collector: the CPU time in the idle cell, and the CPU time and the work
// time in the busy cell.
export const OUTCOMES = 3;

// A value at a fraction of the sorted values, as in qa/microbench.js: the value at the index
// floor(fraction * (n - 1)), so the p25 is at 0.25 and the p75 at 0.75 (RFC 0072).
export const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

// The paired difference of each row for one state: its measure less the measure of none in the
// same row, divided by the reads done in its window. control has no reads, so its divisor is
// given: K, the reads of a window. A row with no read has the difference null. No row is
// removed (RFC 0072, rule 9).
export function pairedDifferences(rows, state, measure, divisor = null)
{
  return rows.map(row =>
  {
    const reads = divisor ?? row[state]?.reads ?? 0;
    return reads > 0 ? (measure(row[state]) - measure(row.none)) / reads : null;
  });
}

// The rows, the rows with no difference, and the median, the p25 and the p75 of the known
// differences.
export function spread(differences)
{
  const known = differences.filter(value => value !== null);
  const value = fraction => known.length ? at(known, fraction) : null;
  return { median: value(0.5), p25: value(0.25), p75: value(0.75), rows: differences.length, missing: differences.length - known.length };
}

// The control of a cell is valid when each row has a difference, and its p25 and its p75 are in
// the band.
export const controlValid = differences => differences.length > 0 && !differences.includes(null) && at(differences, 0.25) >= -CONTROL_BAND_US && at(differences, 0.75) <= CONTROL_BAND_US;

// The outcome of a state: below when its p75 is below the limit, above when its p25 is above the
// limit, and inconclusive otherwise, when a row has no difference, or when the control of its
// cell is not valid.
export function outcome(differences, valid, limit = LIMIT_US)
{
  if (!valid || !differences.length || differences.includes(null)) return 'inconclusive';
  if (at(differences, 0.75) < limit) return 'below';
  if (at(differences, 0.25) > limit) return 'above';
  return 'inconclusive';
}

// The range (largest less smallest) of the known values, or null with fewer than two.
export function range(values)
{
  const known = values.filter(value => typeof value === 'number');
  return known.length < 2 ? null : Math.max(...known) - Math.min(...known);
}

// The share of one core that the neighbors used in a window: their CPU time over the length of
// the window, so windows of different lengths compare. Null when a value is not known.
export const neighborShare = window => typeof window.neighbor_usec === 'number' && window.ms > 0 ? window.neighbor_usec / (window.ms * 1000) : null;

// A changed row: across the windows of the row, the range of the neighbor share (of one core) or
// of the mean frequency (kHz) is at or above its threshold. A threshold that is null is not used.
export function changedRow(windows, thresholds)
{
  const checks = [[neighborShare, thresholds.neighbor_share], [window => window.mean_frequency_khz, thresholds.mean_frequency_khz]];
  return checks.some(([value, threshold]) => typeof threshold === 'number' && (range(windows.map(value)) ?? -Infinity) >= threshold);
}

// A disturbed cell: its control is not valid, and a quarter or more of its measured rows are
// changed rows.
export const disturbed = (valid, changed) => !valid && changed.length > 0 && changed.filter(Boolean).length * 4 >= changed.length;

// The collector that the SOP names: the first collector, in the order of SOP 0019, whose outcome
// is below in each cell and each unit. inconclusive counts as above. A collector without its 3
// outcomes is not named. Null when none is below.
export function namedCollector(outcomes)
{
  return COLLECTORS.find(collector => outcomes[collector]?.length === OUTCOMES && outcomes[collector].every(value => value === 'below')) ?? null;
}

// The threshold of one quantity from the pilot (RFC 0072, rule 1 of the pilot): two times the
// largest range of the quiet and steady rows, at least the floor (0.05 of one core for the
// neighbor share, GATE_LIMIT). It must be below the smallest range of the on-control rows; if
// not, the quantity is not used (null).
export function pilotThreshold(quietAndSteady, onControl, floor = 0)
{
  const known = values => values.filter(value => typeof value === 'number');
  if (!known(quietAndSteady).length || !known(onControl).length) return null;
  const threshold = Math.max(2 * Math.max(...known(quietAndSteady)), floor);
  return threshold < Math.min(...known(onControl)) ? threshold : null;
}

// The growth of the memory of the database from row to row (RFC 0072, "Cause of the OOM kill"):
// the largest anon_bytes of the windows of each row, and the largest of the later rows less that
// of the first row. grows is true when the growth is above the limit. It is null when fewer than
// 2 rows have a value. plv8 keeps about 32 bytes for each execution of a statement that calls a
// plv8 routine, until the session ends. One session for all rows of the busy cell thus increases
// by about 48 MB for each row. With a new session for each row, the growth stays below the limit.
export const MEMORY_GROWTH_LIMIT = 64 * 2 ** 20;
export function memoryGrowth(rows, limit = MEMORY_GROWTH_LIMIT)
{
  const peaks = rows.map(row =>
  {
    const values = STATES.map(state => row[state]?.anon_bytes).filter(value => typeof value === 'number');
    return values.length ? Math.max(...values) : null;
  });
  const known = peaks.filter(value => value !== null);
  if (known.length < 2) return { row_peaks: peaks, growth_bytes: null, grows: null };
  const growth = Math.max(...known.slice(1)) - known[0];
  return { row_peaks: peaks, growth_bytes: growth, grows: growth > limit };
}

// The problems of the instrument cells of a run: a cell whose memory grows above the limit
// from row to row. The session of the busy call then increases again (RFC 0072, "Cause of the
// OOM kill"), so the run fails. A cell with grows false or null gives no problem.
export function memoryProblems(cells, limit = MEMORY_GROWTH_LIMIT)
{
  const MiB = 2 ** 20;
  return Object.entries(cells).filter(([, cell]) => cell?.memory?.grows === true).map(([key, cell]) => `${key}: the anon memory increased by ${Math.round(cell.memory.growth_bytes / MiB)} MiB from the first row, above the limit of ${limit / MiB} MiB`);
}
