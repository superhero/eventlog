// The table state of the pace-window step (RFC 0070, "Change of the method of pace-window"), as a
// pure function, so a test proves it with synthetic input (SOP 0021, step 7).

const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

// The blocks of consumer_group_paces and its index that one operation reads, for each design: the
// median, the smallest and the largest round, and the median ratio of the control over the row
// design, round by round. The row design and its control do the same work, so with an equal table
// state they read the same number of blocks. The numbers are recorded and not judged.
export function blockFacts(rounds)
{
  const ratios = rounds.row.map((blocks, round) => rounds.control[round] / blocks);
  return { ...Object.fromEntries(Object.entries(rounds).map(([design, blocks]) => [design, { median: at(blocks, 0.5), min: Math.min(...blocks), max: Math.max(...blocks) }])),
    control_over_row_median: at(ratios, 0.5) };
}
