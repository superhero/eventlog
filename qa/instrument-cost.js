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

// A value at a fraction of the sorted values, as in qa/microbench.js: the p25 is at 0.25.
export const at = (values, fraction) =>
  [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

// The paired difference of each row for one state: its measure less the measure of none in the
// same row, divided by the reads done in its window. A row with no read has no difference.
export function pairedDifferences(rows, state, measure)
{
  return rows.filter(row => row[state]?.reads > 0).map(row =>
    (measure(row[state]) - measure(row.none)) / row[state].reads
  );
}

// The median, the p25 and the p75 of differences.
export const spread = differences => ({
  median: at(differences, 0.5),
  p25: at(differences, 0.25),
  p75: at(differences, 0.75),
  rows: differences.length,
});

// The control of a cell is valid when its p25 and its p75 are in the band.
export const controlValid = differences =>
  differences.length > 0 && at(differences, 0.25) >= -CONTROL_BAND_US
  && at(differences, 0.75) <= CONTROL_BAND_US;

// The outcome of a state: below when its p75 is below the limit, above when its p25 is above the
// limit, and inconclusive otherwise, or when the control of its cell is not valid.
export function outcome(differences, valid, limit = LIMIT_US)
{
  if (!valid || !differences.length) return 'inconclusive';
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

// A changed row: across the windows of the row, the range of the neighbor CPU time or of the
// mean frequency is at or above its threshold. A threshold that is null is not used.
export function changedRow(windows, thresholds)
{
  const checks = [
    ['neighbor_usec', thresholds.neighbor_usec],
    ['mean_frequency_khz', thresholds.mean_frequency_khz],
  ];
  return checks.some(([key, threshold]) =>
    typeof threshold === 'number'
    && (range(windows.map(window => window[key])) ?? -Infinity) >= threshold
  );
}

// A disturbed cell: its control is not valid, and a quarter or more of its measured rows are
// changed rows.
export const disturbed = (valid, changed) =>
  !valid && changed.length > 0 && changed.filter(Boolean).length * 4 >= changed.length;

// The collector that the SOP names: the first collector, in the order of SOP 0019, whose outcome
// is below in each cell and each unit. inconclusive counts as above. Null when none is below.
export function namedCollector(outcomes)
{
  return COLLECTORS.find(collector =>
    outcomes[collector]?.length > 0 && outcomes[collector].every(value => value === 'below')
  ) ?? null;
}

// The threshold of one quantity from the pilot (RFC 0072, rule 1 of the pilot): two times the
// largest range of the quiet and steady rows, at least the floor. It must be below the smallest
// range of the on-control rows; if not, the quantity is not used (null).
export function pilotThreshold(quietAndSteady, onControl, floor = 0)
{
  const known = values => values.filter(value => typeof value === 'number');
  if (!known(quietAndSteady).length || !known(onControl).length) return null;
  const threshold = Math.max(2 * Math.max(...known(quietAndSteady)), floor);
  return threshold < Math.min(...known(onControl)) ? threshold : null;
}
