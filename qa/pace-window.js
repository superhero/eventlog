// The state of the tables of a step (RFC 0070, "Change of the method of pace-window", and RFC 0071,
// "Why the batch control of L fails"), as pure functions, so a test proves them with synthetic
// input (SOP 0021, step 7).

const at = (values, fraction) => [...values].sort((a, b) => a - b)[Math.floor(fraction * (values.length - 1))];

// The work of one operation, such as the blocks of one table and its indexes, for each design: the
// median, the smallest and the largest round, and the median ratio of the control over the
// reference design, round by round. The reference and its control do the same work, so with an
// equal table state they give the same number. The numbers are recorded and not judged.
export function blockFacts(rounds, reference = 'row')
{
  const ratios = rounds[reference].map((blocks, round) => rounds.control[round] / blocks);
  return { ...Object.fromEntries(Object.entries(rounds).map(([design, blocks]) => [design, { median: at(blocks, 0.5), min: Math.min(...blocks), max: Math.max(...blocks) }])),
    [`control_over_${reference}_median`]: at(ratios, 0.5) };
}

// The interval of the median from the ranks of the values (the sign test), at 95 % or more. It
// needs no form of the distribution. An interval that is wider than the range of the control, 0.98
// to 1.02, shows that the rounds are too few or too short to judge the control. It is recorded and
// not judged. With fewer than 6 values, no interval has 95 %, so the function returns null.
export function medianInterval(values)
{
  const sorted = [...values].sort((a, b) => a - b), count = sorted.length;
  let probability = 0.5 ** count, below = probability, rank = 0;
  while (below <= 0.025)
  {
    rank++;
    probability *= (count - rank + 1) / rank;
    below += probability;
  }
  return rank ? { low: sorted[rank - 1], high: sorted[count - rank] } : null;
}
