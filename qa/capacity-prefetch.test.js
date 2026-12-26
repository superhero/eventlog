import { test } from "node:test";
import assert from "node:assert/strict";
import { capacityOptions, compareReports, workloads } from "./capacity-core.js";
import {
  arrivalTimes,
  backlogSize,
  callEvidence,
  callWatch,
  cellValues,
  compareValue,
  counterChanges,
  designs,
  judgementText,
  judgePrefetch,
  judgeWorkload,
  limitsExceeded,
  mergeCells,
  prefetchFlags,
  processingTimes,
  requiredWorkloads,
  roundOrder,
  slowCallsText,
  slotPeak,
  slotRate,
  SLOTS,
  statePeaks,
  waitOf,
  workerSlots,
  workerUse,
} from "./capacity-prefetch.js";

const prefetchNames = [
  "prefetch-short-drain",
  "prefetch-slow-drain",
  "prefetch-mixed-drain",
  "prefetch-short-open",
  "prefetch-slow-open",
  "prefetch-mixed-open",
  "prefetch-mixed-pair",
  "prefetch-paced",
];

test("the prefetch workloads are opt-in, and set their own writers, window and rounds", () =>
{
  for (const profile of ["smoke", "quick", "capacity", "history"])
    assert.ok(!workloads(profile).some(item => item.prefetch), profile);
  const all = workloads("capacity", prefetchNames);
  assert.deepEqual(all.map(item => item.name), prefetchNames);
  assert.deepEqual(all.map(item => item.consumersPerGroup), [1, 1, 1, 1, 1, 1, 2, 1]);
  for (const item of all) assert.ok(item.prefetch.designs.every(name => designs[name]), item.name);
  const args = (...extra) => ["--profile", "capacity", "--only", ...extra];
  assert.throws(() => capacityOptions(args("prefetch-paced")), /needs --jobs/u);
  assert.equal(capacityOptions(args("prefetch-paced", "--jobs")).jobs, true);
  assert.equal(capacityOptions(args("prefetch-slow-open")).repetitions, 3);
  assert.throws(() => capacityOptions(args("prefetch-slow-open", "--writers", "2")), /writers/u);
  assert.throws(() => capacityOptions(args("prefetch-slow-open", "--seconds", "2")), /seconds/u);
  assert.throws(
    () => capacityOptions(args("prefetch-slow-open,append-shared")),
    /only with other prefetch/u,
  );
  // The smoke form has the same names, one round and a short window.
  const [smoke] = workloads("smoke", ["prefetch-slow-open"]);
  assert.deepEqual([smoke.prefetch.rounds, smoke.prefetch.window_seconds], [1, 3]);
});

test("the comparison of two capacity reports leaves out the prefetch cells", () =>
{
  const report = {
    measurements: [{ kind: "prefetch", workload: { name: "prefetch-slow-open" }, variant: "check" }],
  };
  assert.deepEqual(compareReports(report, report).cells, []);
});

test("each limit of a design permits its largest number of unfinished events", () =>
{
  for (const [name, { limits, most }] of Object.entries(designs))
  {
    if (!limits) continue;
    const { consumer_unconfirmed, consumer_ongoing = Infinity, consumer_unfinished = Infinity } =
      limits;
    assert.equal(Math.min(consumer_unfinished, consumer_unconfirmed + consumer_ongoing), most, name);
  }
  assert.deepEqual(designs.control, designs.prefetch);
});

test("the processing times and the arrivals are the same for the same seed", () =>
{
  const times = processingTimes("mixed", 95, 7);
  assert.equal(times.length, 95);
  assert.deepEqual(times, processingTimes("mixed", 95, 7));
  assert.notDeepEqual(times, processingTimes("mixed", 95, 8));
  for (let first = 0; first < 90; first += 10)
    assert.equal(times.slice(first, first + 10).reduce((sum, value) => sum + value, 0), 560);
  // The first events of a longer list are the same, so the length of a backlog changes nothing.
  assert.deepEqual(processingTimes("mixed", 200, 7).slice(0, 95), times);
  const arrivals = arrivalTimes(100, 100_000, 7);
  assert.deepEqual(arrivals, arrivalTimes(100, 100_000, 7));
  assert.ok(arrivals.every((at, k) => at < 100_000 && at > (arrivals[k - 1] ?? 0)));
  assert.ok(Math.abs(arrivals.length - 10_000) < 400, String(arrivals.length));
  assert.throws(() => arrivalTimes(0, 1000, 7));
});

test("a backlog is larger than the work of all slots, or of the pace", () =>
{
  assert.equal(slotRate("short"), 200);
  assert.equal(slotRate("slow"), 20);
  assert.equal(slotRate("mixed", 2), 2 * 4000 / 56);
  assert.ok(backlogSize("short", 1, 17) > 200 * 17 + SLOTS);
  assert.equal(backlogSize("short", 1, 10, [100, 1]), 1200);
});

test("each pair of rounds gives each design the same mean place", () =>
{
  const names = ["a", "b", "c", "d", "e"];
  assert.deepEqual(roundOrder(names, 0), names);
  assert.deepEqual(roundOrder(names, 1), [...names].reverse());
  assert.deepEqual(roundOrder(names, 2), ["b", "c", "d", "e", "a"]);
  for (const pair of [0, 2, 4]) for (const name of names)
    assert.equal(roundOrder(names, pair).indexOf(name) + roundOrder(names, pair + 1).indexOf(name), 4);
});

// Starts the next event of the slots, and gives its ID.
const begin = (slots, at, planned = 10) =>
{
  const id = slots.admit();
  if (id !== null) slots.started(id, planned, at);
  return id;
};

test("a slot is taken by the confirmation, and is free only after the finalization", () =>
{
  const slots = workerSlots(2);
  for (const [k, id] of ["a", "b", "c"].entries()) slots.assigned(id, k, 0);
  // Both slots are taken before a confirmation returns, so no third call starts.
  assert.deepEqual([slots.admit(), slots.admit(), slots.admit()], ["a", "b", null]);
  slots.started("a", 10, 1);
  slots.started("b", 10, 2);
  assert.equal(slots.admit(), null);
  slots.ended("a", 11);
  assert.deepEqual([slots.used(), slots.admit()], [2, null]);
  slots.finalized("a", 13);
  assert.deepEqual([slots.used(), slots.admit(), slots.admit()], [1, "c", null]);
  assert.equal(slots.waiting(), 0);
  const [a, , c] = slots.records();
  assert.deepEqual([a.k, a.assigned, a.started, a.planned, a.ended, a.finalized], [
    0,
    0,
    1,
    10,
    11,
    13,
  ]);
  assert.equal(c.state, "confirming");
});

test("a refused event keeps its place and frees its slot, and a stop starts no more work", () =>
{
  const slots = workerSlots(1);
  for (const [k, id] of ["a", "b"].entries()) slots.assigned(id, k, 0);
  assert.equal(slots.admit(), "a");
  slots.refused("a");
  assert.deepEqual([slots.used(), slots.refusals(), slots.waiting()], [0, 1, 2]);
  assert.equal(begin(slots, 1), "a");
  slots.stop();
  slots.ended("a", 11);
  slots.finalized("a", 12);
  assert.deepEqual([slots.used(), slots.admit()], [0, null]);
});

test("an event in a wrong state is an error", () =>
{
  const slots = workerSlots(2);
  slots.assigned("a", 0, 0);
  assert.throws(() => slots.assigned("a", 0, 1), /two times/u);
  assert.throws(() => slots.started("a", 10, 1), /waiting, not confirming/u);
  assert.throws(() => slots.finalized("b", 1), /not known/u);
  begin(slots, 1);
  assert.throws(() => slots.finalized("a", 2), /working, not ended/u);
  slots.ended("a", 11);
  slots.finalized("a", 12);
  assert.throws(() => slots.finalized("a", 13), /finalized, not ended/u);
});

const record = (k, started, planned, finalized) => ({
  id: String(k),
  k,
  started,
  planned,
  ended: started === null ? null : started + planned,
  finalized,
});

test("the use of the workers takes only the part of the work that is in the window", () =>
{
  const records = [
    record(0, 50, 100, 155), // 50 ms in the window
    record(1, 100, 100, 210), // 100 ms
    record(2, 180, 100, 290), // 20 ms
    record(3, 0, 100, 120), // ends at the start
    record(4, 200, 100, 310), // starts at the end
    record(5, null, null, null),
  ];
  assert.equal(workerUse(records, { from: 100, to: 200, slots: 2 }), 170 / 200);
  // A timer that ends late does not add to the use.
  const late = [{ ...record(0, 100, 50, 200), ended: 190 }];
  assert.equal(workerUse(late, { from: 100, to: 200, slots: 1 }), 0.5);
});

test("the peak of the slots counts from the start to the finalization", () =>
{
  assert.equal(slotPeak([record(0, 0, 10, 15), record(1, 15, 10, 30)]), 1);
  assert.equal(slotPeak([record(0, 0, 10, 15), record(1, 14, 10, 30)]), 2);
  // An event with no finalization keeps its slot.
  assert.equal(slotPeak([record(0, 0, 10, null), record(1, 50, 10, 70)]), 2);
  assert.equal(slotPeak([]), 0);
});

const rows = list =>
  list.map(([event, queued, consumer = "c1"], index) => ({
    id: String(index + 8),
    event,
    queued_event_id: queued,
    consumer_id: consumer,
  }));

test("the peaks of the log: the unfinished work is the unconfirmed and the ongoing work", () =>
{
  const list = rows([
    ["event queued", "1"],
    ["event confirmed", "1"],
    ["event assigned", "2"],
    ["event confirmed", "2"],
    ["event assigned", "3"],
    ["event finalized", "1"],
    ["event confirmed", "3"],
    ["event finalized", "2"],
    ["event finalized", "3"],
  ]);
  const expected = { unconfirmed: 1, ongoing: 2, unfinished: 3 };
  assert.deepEqual(statePeaks(list), { group: expected, consumer: expected });
  // The order is the number of the ID, also from 9 to 10, and not the order of the rows.
  assert.deepEqual(statePeaks([...list].reverse()).group, expected);
});

test("the peak of a confirmation is not one event too high, and each end frees the work", () =>
{
  assert.deepEqual(
    statePeaks(rows([["event queued", "1"], ["event confirmed", "1"]])).group,
    { unconfirmed: 1, ongoing: 1, unfinished: 1 },
  );
  for (const end of ["event released", "event recovered", "event dead-lettered"])
  {
    const peaks = statePeaks(rows([["event queued", "1"], [end, "1"], ["event assigned", "2"]]));
    assert.equal(peaks.group.unfinished, 1, end);
  }
});

test("the peaks of a consumer are not the peaks of its group", () =>
{
  const peaks = statePeaks(
    rows([["event queued", "1", "c1"], ["event queued", "2", "c2"], ["event confirmed", "2", "c2"]]),
  );
  assert.deepEqual(peaks.group, { unconfirmed: 2, ongoing: 1, unfinished: 2 });
  assert.deepEqual(peaks.consumer, { unconfirmed: 1, ongoing: 1, unfinished: 1 });
});

test("a peak on a limit is permitted, and a peak above it is not", () =>
{
  const state = { unconfirmed: 1, ongoing: 4, unfinished: 5 };
  const peaks = { group: state, consumer: state };
  assert.deepEqual(limitsExceeded(designs.prefetch.limits, peaks), []);
  assert.deepEqual(limitsExceeded(designs.strict.limits, peaks), ["consumer_unfinished"]);
  assert.deepEqual(limitsExceeded({ group_ongoing: 3 }, peaks), ["group_ongoing"]);
  assert.deepEqual(limitsExceeded(null, peaks), []);
});

const peaksOf = unfinished => ({ consumer: { unconfirmed: 1, ongoing: 4, unfinished } });
const cellFlags = changes =>
  prefetchFlags({
    load: "drain",
    most: 5,
    peaks: peaksOf(5),
    started: 90,
    published: 100,
    timerLateP99: 5,
    generatorCores: 0.5,
    databaseCpu: { cpu_quota_saturated: false },
    ...changes,
  });

test("the flags of rule B1, on each side of their limits", () =>
{
  assert.deepEqual(cellFlags({}), []);
  assert.deepEqual(cellFlags({ timerLateP99: 5.1 }), ["timer_late"]);
  assert.deepEqual(cellFlags({ generatorCores: 0.9 }), ["generator_limited"]);
  assert.deepEqual(cellFlags({ started: 100 }), ["backlog_ended"]);
  assert.deepEqual(cellFlags({ peaks: peaksOf(4) }), ["peak_not_reached"]);
  assert.deepEqual(cellFlags({ peaks: peaksOf(4), paced: true }), []);
  assert.deepEqual(cellFlags({ databaseCpu: null }), ["database_resource_counters_unavailable"]);
  assert.deepEqual(cellFlags({ databaseCpu: { cpu_quota_saturated: true } }), [
    "cpu_quota_saturated",
  ]);
  assert.deepEqual(cellFlags({ refusals: 1 }), ["confirmation_refused"]);
  assert.deepEqual(cellFlags({ errors: 1, ended: false }), ["call_failed", "open_work_not_ended"]);
  const open = { load: "open", started: 100, peaks: peaksOf(3), arrivalLateP99: 5, delays: 200 };
  assert.deepEqual(cellFlags(open), []);
  assert.deepEqual(cellFlags({ ...open, arrivalLateP99: 5.1 }), ["arrival_late"]);
  assert.deepEqual(cellFlags({ ...open, delays: 199 }), ["insufficient_p95_samples"]);
});

test("the values of a cell: the delay of the arrivals in the window, and the CPU for each event", () =>
{
  const records = [record(0, 95, 10, 110), record(1, 130, 10, 145), record(2, 215, 10, 230)];
  const cell = cellValues({
    records,
    arrivals: [90, 100, 199],
    from: 100,
    to: 200,
    slots: 1,
    cpuUsec: 5000,
  });
  assert.deepEqual([cell.queue_delay.samples, cell.queue_delay.p50_ms, cell.queue_delay_p95_ms], [
    2,
    16,
    30,
  ]);
  assert.equal(cell.database_cpu_usec_per_event, 2500);
  assert.equal(cell.finalized_per_second, 20);
  assert.equal(cell.timer_late.p99_ms, 0);
  // The CPU time and its events have the same span, which can end after the window.
  const wide = cellValues({ records, from: 100, to: 200, finalizedTo: 240, slots: 1, cpuUsec: 6000 });
  assert.equal(wide.database_cpu_usec_per_event, 2000);
  assert.equal(wide.queue_delay_p95_ms, null);
});

test("a gain and a loss start on their limits", () =>
{
  const result = (name, value, base = 100) => compareValue(name, [value], [base]).result;
  const cases = [
    ["worker_use", 103, 102.9, "gain"],
    ["worker_use", 97, 97.1, "loss"],
    ["queue_delay_p95_ms", 90, 90.1, "gain"],
    ["queue_delay_p95_ms", 110, 109.9, "loss"],
    ["database_cpu_usec_per_event", 90, 90.1, "gain"],
    ["database_cpu_usec_per_event", 110, 109.9, "loss"],
  ];
  for (const [name, on, inside, expected] of cases)
  {
    assert.equal(result(name, on), expected, `${name} ${on}`);
    assert.equal(result(name, inside), "same", `${name} ${inside}`);
  }
  // A delay of a few ms also needs a difference of 5 ms.
  assert.equal(result("queue_delay_p95_ms", 14.9, 10), "same");
  assert.equal(result("queue_delay_p95_ms", 15, 10), "loss");
});

test("the ratio is the median of the ratios of the rounds, and a missing value gives none", () =>
{
  const compared = compareValue("worker_use", [10, 20, 90], [10, 10, 100]);
  assert.deepEqual([compared.ratio, compared.minimum, compared.maximum], [1, 0.9, 2]);
  assert.equal(compareValue("worker_use", [1, 3], [1, 1]).ratio, 2);
  assert.equal(compareValue("worker_use", [1, null], [1, 1]), null);
  assert.equal(compareValue("worker_use", [1], [1, 1]), null);
  assert.equal(compareValue("worker_use", [], []), null);
});

// The cells of each workload with no pace, in 6 rounds, with the same values in each design. A
// change gives the values of one design in the workloads that a name selects.
const unpaced = workloads("capacity", prefetchNames).filter(item => !item.paces);
const cellsOf = (changes = [], list = unpaced) =>
  list.flatMap(workload =>
    workload.prefetch.designs.flatMap(design =>
      Array.from({ length: 6 }, (_, round) => ({
        workload,
        design,
        round,
        flags: [],
        limits_exceeded: [],
        paced: null,
        worker_use: 0.8,
        queue_delay_p95_ms: 100,
        database_cpu_usec_per_event: 1000,
        ...Object.assign({}, ...changes.filter(([name, on]) =>
          name === design && workload.name.includes(on)).map(([, , change]) => change)),
      }))
    )
  );
const names = unpaced.map(item => item.name);
const decide = changes => judgePrefetch(cellsOf(changes), names);

test("the decision table of question 8", () =>
{
  const strict = { unfinished: "a limit at the slots", unconfirmed: "1", ongoing: "a limit at the slots" };
  assert.deepEqual(decide([]).decision, strict);
  // The prefetch gains when strict is worse.
  const gain = ["strict", "short-drain", { worker_use: 0.7 }];
  const loss = ["strict", "mixed-pair", { queue_delay_p95_ms: 50 }];
  assert.equal(decide([gain]).decision.unfinished, "no limit");
  assert.equal(decide([gain, loss]).decision.unfinished, "no limit, and a guide for each case");
  assert.equal(decide([loss]).decision.unfinished, "a limit at the slots");
  const deep = ["deep", "short-drain", { worker_use: 0.9 }];
  assert.equal(decide([deep]).decision.unconfirmed, "a new review of the values 1 to 4");
  assert.equal(
    decide([deep, ["deep", "mixed-pair", { queue_delay_p95_ms: 200 }]]).decision.unconfirmed,
    "1",
  );
  // The limits can cost 1.50 times the CPU time of a group with no limits, and no use or delay.
  const cpu = value => decide([["none", "slow-open", { database_cpu_usec_per_event: value }]]);
  assert.equal(cpu(1000 / 1.5).decision.ongoing, "a limit at the slots");
  assert.equal(cpu(1000 / 1.51).decision.ongoing, "no limit");
  assert.equal(decide([["none", "slow-drain", { worker_use: 0.9 }]]).decision.ongoing, "no limit");
});

test("no decision with a workload that is missing or not valid, or with an exceeded limit", () =>
{
  const reasons = changes =>
  {
    const judged = decide(changes);
    assert.equal(judged.decision, null);
    return judged.reasons.join("; ");
  };
  assert.match(
    judgePrefetch(cellsOf([], unpaced.slice(1)), names).reasons.join(),
    /prefetch-short-drain is not in the run/u,
  );
  assert.match(reasons([["deep", "slow-open", { flags: ["timer_late"] }]]), /slow-open is not valid/u);
  assert.match(
    reasons([["strict", "slow-open", { limits_exceeded: ["consumer_unfinished"] }]]),
    /a limit is exceeded in strict/u,
  );
  assert.match(reasons([["control", "slow-open", { queue_delay_p95_ms: 106 }]]), /not valid/u);
});

test("the control range of rule B2, and complete rounds", () =>
{
  const valid = (name, change) =>
    judgeWorkload(cellsOf([["control", "", change]], unpaced.filter(item =>
      item.name === name))).valid;
  assert.ok(valid("prefetch-slow-drain", { worker_use: 0.8 * 1.02 - 1e-9 }));
  assert.ok(!valid("prefetch-slow-drain", { worker_use: 0.8 * 1.021 }));
  assert.ok(!valid("prefetch-slow-drain", { worker_use: 0.8 * 0.979 }));
  assert.ok(!valid("prefetch-slow-drain", { database_cpu_usec_per_event: 1051 }));
  assert.ok(valid("prefetch-slow-open", { queue_delay_p95_ms: 105 }));
  assert.ok(!valid("prefetch-slow-open", { queue_delay_p95_ms: 94 }));
  assert.ok(!valid("prefetch-slow-open", { queue_delay_p95_ms: null }));
  // A difference of at most 2.5 ms is valid at each ratio.
  const [slowOpen] = unpaced.filter(item => item.name === "prefetch-slow-open");
  const small = delay =>
    judgeWorkload(cellsOf([], [slowOpen]).map(cell => ({
      ...cell,
      queue_delay_p95_ms: cell.design === "control" ? delay : 10,
    }))).valid;
  assert.deepEqual([small(12.5), small(12.6)], [true, false]);
  const cells = cellsOf([], [slowOpen]).filter(cell => cell.design !== "deep" || cell.round !== 3);
  assert.match(judgeWorkload(cells).problems.join(), /the rounds of deep are not complete/u);
});

test("the paced workload has two rounds, no ratio, and rule B4", () =>
{
  const [paced] = workloads("capacity", ["prefetch-paced"]);
  const cells = above =>
    cellsOf([], [paced]).filter(cell => cell.round < 2).map(cell => ({
      ...cell,
      paced: { above_pace: above && cell.design === "deep" && cell.round === 1 },
    }));
  const judged = judgeWorkload(cells(false));
  assert.deepEqual([judged.valid, judged.above_pace, judged.comparisons], [true, [], {}]);
  assert.deepEqual(judgeWorkload(cells(true)).above_pace, ["deep"]);
});

test("a second run replaces only a workload that was not valid, one time", () =>
{
  assert.deepEqual(requiredWorkloads(), prefetchNames);
  const list = unpaced.filter(item => ["prefetch-slow-open", "prefetch-slow-drain"].includes(item.name));
  const run = (cpu, flagged = []) =>
    cellsOf([], list).map(cell => ({
      ...cell,
      database_cpu_usec_per_event: cpu,
      flags: flagged.includes(cell.workload.name) ? ["timer_late"] : [],
    }));
  const cpuOf = (reports, name) =>
    [...new Set(mergeCells(reports).filter(cell => cell.workload.name === name).map(cell =>
      cell.database_cpu_usec_per_event))];
  const reports = [run(1, ["prefetch-slow-open"]), run(2, ["prefetch-slow-open"]), run(3)];
  assert.deepEqual(cpuOf(reports, "prefetch-slow-drain"), [1]);
  // The second run is the one repeat, also when it is not valid.
  assert.deepEqual(cpuOf(reports, "prefetch-slow-open"), [2]);
  assert.equal(mergeCells(reports).length, 2 * 5 * 6);
});

test("the text of a judgement has each workload and the decision", () =>
{
  const text = judgementText(decide([]));
  assert.equal(text.filter(line => line.endsWith(": valid")).length, 7);
  assert.match(text.at(-1), /^Decision: unfinished: a limit at the slots; unconfirmed: 1/u);
  assert.match(
    judgementText(judgePrefetch(cellsOf([], unpaced.slice(1)), names)).at(-1),
    /^No decision/u,
  );
});

// A clock and timers that the test moves, so no result depends on the speed of the machine.
function fakeTime()
{
  let now = 0, next = 0;
  const timers = new Map();
  const timer = (run, ms) => (timers.set(++next, { at: now + ms, run }), next);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    clock: () => now,
    timer,
    clear: id => timers.delete(id),
    wait: ms => new Promise(resolve => timer(resolve, ms)),
    async to(end)
    {
      await settle();
      for (;;)
      {
        const due = [...timers].filter(([, item]) => item.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = Math.max(now, due[1].at);
        timers.delete(due[0]);
        due[1].run();
        await settle();
      }
      now = end;
      await settle();
    },
    // The process stops until `end`: no timer runs before it.
    stall(end)
    {
      now = end;
    },
    pending: () => timers.size,
  };
}

test("the watch samples only while a call is open longer than 50 ms", async () =>
{
  const time = fakeTime();
  let reads = 0, answer;
  const sample = async () =>
  {
    reads++;
    if (reads === 2) throw new Error("no answer");
    return [{ pid: 1, state: "active", wait: "IO:WalSync" }];
  };
  const watch = callWatch({ ...time, sample });
  const send = kind =>
    watch.call({ kind, event: "7", pid: 1 }, () => new Promise((resolve, reject) =>
      answer = { resolve, reject }));
  const fast = send("confirm");
  await time.to(49);
  answer.resolve("a");
  assert.equal(await fast, "a");
  await time.to(200);
  assert.deepEqual([reads, time.pending()], [0, 0]);
  const slow = send("finalize");
  await time.to(315);
  assert.equal(reads, 4);
  answer.reject(new Error("refused"));
  await assert.rejects(slow, /refused/u);
  await time.to(1000);
  assert.deepEqual([reads, time.pending()], [4, 0]);
  await watch.stop();
  const { calls, samples } = watch;
  assert.deepEqual(calls.map(call => [call.sent, call.watched, call.returned, call.failed]), [
    [0, null, 49, false],
    [200, 250, 315, true],
  ]);
  assert.deepEqual(samples.map(taken => [taken.from, taken.error]), [
    [250, null],
    [270, "no answer"],
    [290, null],
    [310, null],
  ]);
  // The failed sample gives no wait, and the call stays in the evidence.
  const evidence = callEvidence({ calls, samples, from: 0, to: 1000 });
  assert.deepEqual([evidence.samples, evidence.sample_errors, evidence.open], [4, 1, 0]);
  assert.deepEqual(evidence.slow.slowest[0].waits, { "IO:WalSync": 3 });
  assert.equal(evidence.slow.slowest[0].failed, true);
});

test("a stopped watch does not wait for a call that never returns", async () =>
{
  const time = fakeTime();
  const watch = callWatch({ ...time, sample: async () => [] });
  void watch.call({ kind: "confirm", event: "1", pid: 1 }, () => new Promise(() =>
  {}));
  await time.to(60);
  const stopped = watch.stop();
  await time.to(100);
  await stopped;
  await time.to(500);
  assert.equal(watch.samples.length, 1);
  assert.equal(callEvidence({ ...watch, from: 0, to: 500 }).open, 1);
});

test("a client that stops shows in the lateness of the timer, not in a wait of the server", async () =>
{
  const time = fakeTime();
  const watch = callWatch({ ...time, sample: async () => [{ pid: 1, state: "idle", wait: "Client:ClientRead" }] });
  let answer;
  const call = watch.call({ kind: "confirm", event: "1", pid: 1 }, () => new Promise(resolve => answer = resolve));
  time.stall(400);
  await time.to(400);
  answer();
  await call;
  const [slow] = callEvidence({ ...watch, from: 0, to: 500 }).slow.slowest;
  assert.deepEqual([slow.ms, slow.timer_late_ms, slow.wait], [400, 350, "client or network"]);
});

test("the wait of a process names the wait of the process that holds its lock", () =>
{
  const rows = [
    { pid: 1, state: "active", wait: "Lock:advisory", blocked_by: [2] },
    { pid: 2, state: "active", wait: "IO:WalSync", blocked_by: null },
    { pid: 3, state: "active", wait: null },
    { pid: 4, state: "idle", wait: "Client:ClientRead" },
    { pid: 5, state: null, wait: "Timeout:CheckpointWriteDelay" },
    { pid: 6, state: "active", wait: "Lock:tuple", blocked_by: [7] },
    { pid: 7, state: "active", wait: "Lock:transactionid", blocked_by: [6] },
  ];
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(pid => waitOf(rows, pid)), [
    "Lock:advisory behind IO:WalSync",
    "IO:WalSync",
    "running",
    "client or network",
    "Timeout:CheckpointWriteDelay",
    "no process",
  ]);
  // Two processes that wait for each other end the chain.
  assert.equal(waitOf(rows, 6), "Lock:tuple behind Lock:transactionid");
});

test("the evidence of the slow calls of a cell", () =>
{
  const call = (kind, sent, returned, more = {}) => ({ kind, event: `${sent}`, pid: 1, queued: sent - 5, sent, returned, watched: returned - sent > 50 ? sent + 50 : null, failed: false, ...more });
  const calls = [
    ...Array.from({ length: 200 }, (_, index) => call("confirm", 1000 + index * 10, 1004 + index * 10)),
    call("finalize", 3100, 3199.9),
    call("finalize", 3200, 3300),
    call("confirm", 900, 1300),
    call("publish", 3400, 3600, { queued: undefined }),
    call("confirm", 3700, null),
  ];
  const row = (pid, wait, state = "active", type = "client backend") => ({ pid, backend_type: type, state, wait });
  const samples = [
    // It starts before the call of 3200, so it does not count for it.
    { from: 3199, to: 3201, rows: [row(1, "Lock:advisory")], error: null },
    { from: 3250, to: 3251, rows: [row(1, "IO:WalSync"), row(9, "IO:DataFileSync", null, "checkpointer"), row(8, null, "idle")], error: null },
    { from: 3270, to: 3299, rows: [row(1, "IO:WalSync")], error: null },
    { from: 3290, to: 3295, rows: [row(1, null)], error: null },
  ];
  const evidence = callEvidence({ calls, samples, from: 1000, to: 3500 });
  assert.deepEqual([evidence.calls.confirm.samples, evidence.calls.confirm.max_ms, evidence.calls.confirm.p95_ms], [200, 4, 4]);
  assert.deepEqual([evidence.calls.finalize.samples, evidence.calls.finalize.max_ms, evidence.open], [2, 100, 1]);
  // The limit of 100 ms counts as slow. The slowest is first, and the warm-up is marked.
  assert.deepEqual(evidence.slow.slowest.map(item => [item.kind, item.ms, item.in_window, item.queued_ms]), [
    ["confirm", 400, false, 5],
    ["publish", 200, true, null],
    ["finalize", 100, true, 5],
  ]);
  const last = evidence.slow.slowest[2];
  assert.deepEqual([last.wait, last.waits, last.samples, last.sampler_max_ms, last.at_ms], ["IO:WalSync", { "IO:WalSync": 2, running: 1 }, 3, 29, 2200]);
  assert.deepEqual(last.others, { "checkpointer: IO:DataFileSync": 1 });
  assert.deepEqual([evidence.slow.count, evidence.slow.in_window, evidence.slow.total_ms], [3, 2, 700]);
  assert.deepEqual(evidence.slow.waits, { "not sampled": 2, "IO:WalSync": 1 });
  assert.equal(callEvidence({ calls, samples, from: 1000, to: 3500, keep: 1 }).slow.slowest.length, 1);
  assert.equal(slowCallsText({ ...evidence, retries: 0 }), "  slow calls: 3 (2 in the window), max=400ms, waits: not sampled 2, IO:WalSync 1, retries=0");
  // A cell with no slow call prints nothing.
  const quick = callEvidence({ calls: calls.slice(0, 201), samples: [], from: 1000, to: 3500 });
  assert.equal(slowCallsText({ ...quick, retries: 0 }), null);
});

test("the changes of the counters: a new row starts at 0, and an unknown value is null", () =>
{
  assert.deepEqual(
    counterChanges({ a: { syncs: 2, sync_ms: 1.5, other: null } }, { a: { syncs: 5, sync_ms: 4, other: 3 }, b: { syncs: 1 } }),
    { a: { syncs: 3, sync_ms: 2.5, other: null }, b: { syncs: 1 } },
  );
});
