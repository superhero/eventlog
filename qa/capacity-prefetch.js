import { compare } from "./backlog.js";
import { percentiles, workloads } from "./capacity-core.js";

// The benchmark of the prefetch of a consumer (RFC 0069, question 8): the designs, the work, the
// slots of a consumer, the peaks and the rules, as pure functions. qa/capacity.js only sends the
// calls and collects the records.

// The events that one consumer can process at the same time.
export const SLOTS = 4;

// The limits of the group in each design, as the body of "consumer group limited". Null is a group
// with no limits. `most` is the largest number of unfinished events of one consumer.
export const designs = {
  none: { limits: null, most: SLOTS + 1 },
  prefetch: { limits: { consumer_unconfirmed: 1, consumer_ongoing: SLOTS }, most: SLOTS + 1 },
  control: { limits: { consumer_unconfirmed: 1, consumer_ongoing: SLOTS }, most: SLOTS + 1 },
  strict: { limits: { consumer_unconfirmed: 1, consumer_unfinished: SLOTS }, most: SLOTS },
  deep: { limits: { consumer_unconfirmed: SLOTS, consumer_ongoing: SLOTS }, most: SLOTS * 2 },
};

// The processing times in ms, as a block: each block of events has these times, in a random order.
// Thus each block has the same sum.
export const processing = {
  short: [20],
  slow: [200],
  mixed: [20, 20, 20, 20, 20, 20, 20, 20, 200, 200],
};

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

// The events that all slots can process in each second, with no time between two events.
export function slotRate(kind, consumers = 1)
{
  return consumers * SLOTS * 1000 / mean(processing[kind]);
}

// The random seed of a round. Each design of the round gets the same one.
export const SEED = 20261226;

// A generator of numbers from 0 to 1 with a fixed seed (mulberry32).
export function randomFrom(seed)
{
  let state = seed >>> 0;
  return () =>
  {
    state = state + 0x6D2B79F5 >>> 0;
    let value = Math.imul(state ^ state >>> 15, state | 1);
    value = value + Math.imul(value ^ value >>> 7, value | 61) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

// The processing time of each event, by its number.
export function processingTimes(kind, count, seed)
{
  const random = randomFrom(seed), times = [];
  while (times.length < count)
  {
    const block = [...processing[kind]];
    for (let last = block.length - 1; last > 0; last--)
    {
      const other = Math.floor(random() * (last + 1));
      [block[last], block[other]] = [block[other], block[last]];
    }
    times.push(...block);
  }
  return times.slice(0, count);
}

// The arrivals of an open loop in ms from its start, below `ms`: random gaps with a mean rate for
// each second (Poisson).
export function arrivalTimes(rate, ms, seed)
{
  if (!(rate > 0)) throw new Error("rate must be above 0");
  const random = randomFrom(seed), times = [];
  for (let at = 0;;)
  {
    at += -Math.log(1 - random()) * 1000 / rate;
    if (at >= ms) return times;
    times.push(at);
  }
}

// The size of a backlog that cannot end in `seconds`: the slots or the pace limit the work.
export function backlogSize(kind, consumers, seconds, pace = null)
{
  return Math.ceil(
    Math.min(slotRate(kind, consumers), pace ? pace[0] / pace[1] : Infinity) * seconds * 1.1,
  ) + 100;
}

// The order of the designs in a round: the second round of a pair is the reverse of the first, and
// each pair starts one design later.
export function roundOrder(names, round)
{
  const shift = Math.floor(round / 2) % names.length;
  const order = [...names.slice(shift), ...names.slice(0, shift)];
  return round % 2 ? order.reverse() : order;
}

// The slots of one consumer. admit() gives the next assigned event when a slot is free, and takes
// the slot for its confirmation. started() begins the work, ended() ends it, and finalized() frees
// the slot. refused() gives the event back to the front, and frees the slot. After stop(), no
// more event starts. An event in a wrong state is an error, so an event never takes two slots.
export function workerSlots(slots = SLOTS)
{
  const waiting = [], records = new Map();
  let used = 0, open = true, refusals = 0;
  const take = (id, state) =>
  {
    const record = records.get(id);
    if (record?.state !== state)
      throw new Error(`event ${id} is ${record?.state ?? "not known"}, not ${state}`);
    return record;
  };
  return {
    assigned(id, k, at)
    {
      if (records.has(id)) throw new Error(`event ${id} is assigned two times`);
      records.set(id, {
        id,
        k,
        state: "waiting",
        assigned: at,
        started: null,
        planned: null,
        ended: null,
        finalized: null,
      });
      waiting.push(id);
    },
    admit()
    {
      if (!open || used >= slots || !waiting.length) return null;
      const id = waiting.shift();
      take(id, "waiting").state = "confirming";
      used++;
      return id;
    },
    refused(id)
    {
      take(id, "confirming").state = "waiting";
      waiting.unshift(id);
      used--;
      refusals++;
    },
    started(id, planned, at)
    {
      Object.assign(take(id, "confirming"), { state: "working", started: at, planned });
    },
    ended(id, at)
    {
      Object.assign(take(id, "working"), { state: "ended", ended: at });
    },
    finalized(id, at)
    {
      Object.assign(take(id, "ended"), { state: "finalized", finalized: at });
      used--;
    },
    stop()
    {
      open = false;
    },
    used: () => used,
    waiting: () => waiting.length,
    refusals: () => refusals,
    records: () => [...records.values()],
  };
}

// The use of the workers in [from, to): the part of the processing times that is in it, divided by
// the time of all slots. It uses the planned times, so a late timer does not add to it.
export function workerUse(records, { from, to, slots })
{
  const busy = records.filter(record => record.started !== null)
    .reduce(
      (sum, record) =>
        sum
        + Math.max(
          0,
          Math.min(to, record.started + record.planned) - Math.max(from, record.started),
        ),
      0,
    );
  return busy / (slots * (to - from));
}

// The largest number of slots in use at one time, from the start of the work to the return of the
// finalization. An end and a start at the same time are not two slots.
export function slotPeak(records)
{
  const steps = records.filter(record => record.started !== null).flatMap(
    record => [[record.started, 1], ...record.finalized === null ? [] : [[record.finalized, -1]]],
  );
  let count = 0, peak = 0;
  for (const [, step] of steps.sort((a, b) => a[0] - b[0] || a[1] - b[1]))
  {
    count += step;
    peak = Math.max(peak, count);
  }
  return peak;
}

// The peaks of the unconfirmed, the ongoing and the unfinished events of one group, and of the
// consumer with the most, from the rows of lifecycleEventsQuery. In one group the order of the
// event IDs is the commit order, so each committed state counts, also a short one.
export function statePeaks(rows)
{
  const held = new Map(), counts = new Map();
  const empty = () => ({ unconfirmed: 0, ongoing: 0, unfinished: 0 });
  const peaks = { group: empty(), consumer: empty() };
  const change = (consumer, state, step) =>
  {
    for (const [scope, key] of [["group", ""], ["consumer", consumer]])
    {
      const count = counts.get(key) ?? empty();
      count[state] += step;
      count.unfinished += step;
      counts.set(key, count);
      // A confirmation removes one state before it adds the other, so its middle is no peak.
      if (step > 0)
      {
        for (const name of Object.keys(count))
          peaks[scope][name] = Math.max(peaks[scope][name], count[name]);
      }
    }
  };
  for (const row of [...rows].sort((a, b) => compare(a.id, b.id)))
  {
    const now = held.get(row.queued_event_id);
    if (now) change(now.consumer, now.state, -1);
    held.delete(row.queued_event_id);
    const state = ["event queued", "event assigned"].includes(row.event)
      ? "unconfirmed"
      : row.event === "event confirmed"
        ? "ongoing"
        : null;
    if (!state) continue;
    held.set(row.queued_event_id, { consumer: row.consumer_id, state });
    change(row.consumer_id, state, 1);
  }
  return peaks;
}

// The limits that a peak is above: rule B3.
export function limitsExceeded(limits, peaks)
{
  return Object.entries(limits ?? {}).filter(([name, limit]) =>
  {
    const [scope, state] = name.split("_");
    return peaks[scope][state] > limit;
  }).map(([name]) => name);
}

// The flags of a cell that make it not valid: rule B1. A pace or an open loop does not fill the
// slots at each time, so only a backlog must reach the peak of its design.
export const LATE_MS = 5;
export function prefetchFlags(
  {
    load,
    paced = false,
    most,
    peaks,
    started,
    published,
    timerLateP99,
    arrivalLateP99 = null,
    delays = null,
    generatorCores,
    databaseCpu,
    refusals = 0,
    errors = 0,
    ended = true,
  },
)
{
  const flags = [];
  if (generatorCores >= 0.9) flags.push("generator_limited");
  if (timerLateP99 > LATE_MS) flags.push("timer_late");
  if (arrivalLateP99 !== null && arrivalLateP99 > LATE_MS) flags.push("arrival_late");
  if (load === "drain" && started >= published) flags.push("backlog_ended");
  if (load === "drain" && !paced && peaks.consumer.unfinished < most)
    flags.push("peak_not_reached");
  if (load === "open" && delays < 200) flags.push("insufficient_p95_samples");
  if (!databaseCpu) flags.push("database_resource_counters_unavailable");
  if (databaseCpu?.cpu_quota_saturated) flags.push("cpu_quota_saturated");
  if (refusals) flags.push("confirmation_refused");
  if (errors) flags.push("call_failed");
  if (!ended) flags.push("open_work_not_ended");
  return flags;
}

// The judged values. `higher` tells if a larger value is better. A change counts from its ratio on,
// and the delay also needs a difference in ms. `control` is the range of rule B2.
const values = {
  worker_use: { loads: ["drain"], higher: true, up: 1.03, down: 0.97, control: [0.98, 1.02] },
  queue_delay_p95_ms: {
    loads: ["open"],
    higher: false,
    up: 1.10,
    down: 0.90,
    ms: 5,
    control: [0.95, 1.05],
    controlMs: 2.5,
  },
  database_cpu_usec_per_event: {
    loads: ["drain", "open"],
    higher: false,
    up: 1.10,
    down: 0.90,
    control: [0.95, 1.05],
  },
};
const median = list =>
{
  const sorted = [...list].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// One value of a design against another design in the same rounds: the median ratio, its range, the
// median difference, and the class of rule B5: gain, loss or same.
export function compareValue(name, design, base)
{
  const rule = values[name];
  if (
    !design.length || design.length !== base.length
    || [...design, ...base].some(value => !Number.isFinite(value) || value <= 0)
  ) return null;
  const ratios = design.map((value, round) => value / base[round]);
  const ratio = median(ratios),
    difference = median(design.map((value, round) => value - base[round]));
  // The tolerance is for the binary form of a ratio that is on the limit, such as 1.03.
  const far = rule.ms === undefined || Math.abs(difference) >= rule.ms - 1e-9;
  const change = far && ratio >= rule.up - 1e-9
    ? "up"
    : far && ratio <= rule.down + 1e-9
      ? "down"
      : null;
  return {
    ratio,
    minimum: Math.min(...ratios),
    maximum: Math.max(...ratios),
    difference,
    result: change === null ? "same" : (change === "up") === rule.higher ? "gain" : "loss",
  };
}

export const comparisons = [
  ["control", "prefetch"],
  ["prefetch", "strict"],
  ["deep", "prefetch"],
  ["prefetch", "none"],
];
// The rounds of a result: two for each of the three repetitions.
export const ROUNDS = 6;

// Applies the rules B1 to B4 to the cells of one workload, and gives each comparison.
export function judgeWorkload(cells, rounds = ROUNDS)
{
  const { load } = cells[0].workload.prefetch, paced = Boolean(cells[0].workload.paces);
  const problems = [
    ...new Set(cells.flatMap(cell => cell.flags.map(flag => `${flag} in ${cell.design}`))),
  ];
  const names = [...new Set(cells.map(cell => cell.design))];
  const of = design =>
    cells.filter(cell => cell.design === design).sort((a, b) => a.round - b.round);
  for (const name of cells[0].workload.prefetch.designs)
  {
    if (
      of(name).map(cell => cell.round).join()
      !== Array.from({ length: paced ? 2 : rounds }, (_, round) => round).join()
    ) problems.push(`the rounds of ${name} are not complete`);
  }
  const rejected = names.filter(name => of(name).some(cell => cell.limits_exceeded.length));
  const abovePace = names.filter(name => of(name).some(cell => cell.paced?.above_pace));
  const compared = {};
  if (!paced)
  {
    for (const [design, base] of comparisons)
    {
      compared[`${design}/${base}`] = Object.fromEntries(
        Object.entries(values).filter(([, rule]) => rule.loads.includes(load))
          .map((
            [name],
          ) => [
            name,
            compareValue(
              name,
              of(design).map(cell => cell[name]),
              of(base).map(cell => cell[name]),
            ),
          ]),
      );
    }
  }
  for (const [name, result] of Object.entries(compared["control/prefetch"] ?? {}))
  {
    const { control, controlMs = 0 } = values[name];
    if (!result) problems.push(`${name} has no value in a round`);
    else if (
      (result.ratio < control[0] || result.ratio > control[1])
      && !(Math.abs(result.difference) <= controlMs)
    ) problems.push(`the control of ${name} is ${result.ratio.toFixed(3)}`);
  }
  return {
    workload: cells[0].workload.name,
    load,
    valid: !problems.length,
    problems,
    rejected,
    above_pace: abovePace,
    comparisons: compared,
  };
}

// The decision of question 8 from the cells of all workloads. Each workload must be there and be
// valid. A design above a limit, or a window above the pace, gives no decision.
export function judgePrefetch(cells, names, rounds = ROUNDS)
{
  const workloads = [...Map.groupBy(cells, cell => cell.workload.name).values()].map(group =>
    judgeWorkload(group, rounds)
  );
  const missing = names.filter(name => !workloads.some(judged => judged.workload === name));
  const reasons = [
    ...missing.map(name => `${name} is not in the run`),
    ...workloads.filter(judged => !judged.valid).map(judged => `${judged.workload} is not valid`),
    ...workloads.filter(judged => judged.rejected.length).map(judged =>
      `${judged.workload}: a limit is exceeded in ${judged.rejected.join(", ")}`
    ),
    ...workloads.filter(judged => judged.above_pace.length).map(judged =>
      `${judged.workload}: a window is above the pace in ${judged.above_pace.join(", ")}`
    ),
  ];
  if (reasons.length) return { workloads, decision: null, reasons };
  const results = pair =>
    workloads.flatMap(judged =>
      Object.entries(judged.comparisons[pair] ?? {}).map(([name, value]) => ({ name, ...value }))
    );
  const has = (pair, result) => results(pair).some(value => value.result === result);
  const cpu = "database_cpu_usec_per_event";
  const kept = results("prefetch/none").every(value =>
    value.name === cpu ? value.ratio <= 1.50 : value.result !== "loss"
  );
  const gain = has("prefetch/strict", "gain"), loss = has("prefetch/strict", "loss");
  return {
    workloads,
    reasons,
    decision: {
      unfinished: !gain
        ? "a limit at the slots"
        : loss
          ? "no limit, and a guide for each case"
          : "no limit",
      unconfirmed: has("deep/prefetch", "gain") && !has("deep/prefetch", "loss")
        ? "a new review of the values 1 to 4"
        : "1",
      ongoing: kept ? "a limit at the slots" : "no limit",
    },
  };
}

// The workloads that the decision needs: B4 needs the paced one.
export const requiredWorkloads = () =>
  workloads("capacity", null, true).filter(item => item.prefetch).map(item => item.name);

// The cells of several reports, in the order of their runs. A workload that is not valid can be
// repeated one time (rule B2), so its next cells replace the first ones. The cells of a workload
// that is valid stay, so a second run cannot select a better result.
export function mergeCells(reports, rounds = ROUNDS)
{
  const kept = new Map();
  for (const cells of reports)
  {
    for (const [name, group] of Map.groupBy(cells, cell => cell.workload.name))
    {
      const earlier = kept.get(name);
      if (earlier && (earlier.runs > 1 || judgeWorkload(earlier.cells, rounds).valid)) continue;
      kept.set(name, { cells: group, runs: (earlier?.runs ?? 0) + 1 });
    }
  }
  return [...kept.values()].flatMap(({ cells }) => cells);
}

// The lines that the run prints for a judgement.
export function judgementText({ workloads, decision, reasons })
{
  const number = value =>
    value === null
      ? "n/a"
      : `${value.ratio.toFixed(3)} (${value.minimum.toFixed(3)} to ${
        value.maximum.toFixed(3)
      }) ${value.result}`;
  const lines = workloads.flatMap(
    judged => [
      `${judged.workload}: ${judged.valid ? "valid" : `NOT VALID: ${judged.problems.join("; ")}`}`,
      ...Object.entries(judged.comparisons).map(([pair, compared]) =>
        `  ${pair}: ${
          Object.entries(compared).map(([name, value]) => `${name} ${number(value)}`).join(", ")
        }`
      ),
    ],
  );
  return [
    ...lines,
    decision
      ? `Decision: unfinished: ${decision.unfinished}; unconfirmed: ${decision.unconfirmed}; ongoing: ${decision.ongoing}`
      : `No decision: ${reasons.join("; ")}`,
  ];
}

// The values of one cell from the records of its slots.
export function cellValues(
  {
    records,
    arrivals = null,
    from,
    to,
    slots,
    finalizedFrom = from,
    finalizedTo = to,
    cpuUsec = null,
  },
)
{
  const done = (start, end) =>
    records.filter(record =>
      record.finalized !== null && record.finalized >= start && record.finalized < end
    ).length;
  const delays = arrivals === null
    ? null
    : records.filter(record =>
      record.started !== null && arrivals[record.k] >= from && arrivals[record.k] < to
    ).map(record => record.started - arrivals[record.k]);
  const events = done(finalizedFrom, finalizedTo);
  const delay = delays && percentiles(delays);
  return {
    worker_use: workerUse(records, { from, to, slots }),
    finalized_per_second: done(from, to) / ((to - from) / 1000),
    slot_peak: slotPeak(records),
    queue_delay: delay,
    queue_delay_p95_ms: delay?.p95_ms ?? null,
    timer_late: percentiles(
      records.filter(record => record.ended !== null).map(record =>
        record.ended - record.started - record.planned
      ),
    ),
    database_cpu_usec_per_event: cpuUsec !== null && events ? cpuUsec / events : null,
  };
}
