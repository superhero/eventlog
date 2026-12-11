<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message } from '../lib/api';
  import { axis, tooltip, type EChartsCoreOption } from '../lib/echarts';
  import { aggregateColor, alphabetical, bytes, count, duration, percent, projectionColors } from '../lib/format';
  import type { AssignmentStatistics, Overview, Part } from '../lib/types';
  import Chart from '../components/Chart.svelte';
  import ErrorNote from '../components/ErrorNote.svelte';
  import SortButton from '../components/SortButton.svelte';

  // The statistical charts of RFC 0054. Each part loads on its own, so a part that the login
  // cannot read shows its error and the other parts stay.
  let overview = $state<Overview | null>(null);
  let error = $state<string | null>(null);

  onMount(async () =>
  {
    try
    {
      overview = await get<Overview>('/api/overview');
    }
    catch (failure)
    {
      error = message(failure);
    }
  });

  function data<T>(part: Part<T> | undefined, fallback: T): T
  {
    return part && 'data' in part ? part.data : fallback;
  }

  const failed = (part: Part<unknown> | undefined): string | null => part && 'error' in part ? part.error : null;

  // The days of the statistics are UTC days, as the database counts them.
  function utcDay(offset: number): string
  {
    const day = new Date();
    day.setUTCDate(day.getUTCDate() - offset);
    return day.toISOString().slice(0, 10);
  }

  const days = [6, 5, 4, 3, 2, 1, 0].map(utcDay);
  const formerDays = [13, 12, 11, 10, 9, 8, 7].map(utcDay);
  const dayLabel = (day: string): string => day.slice(5);

  const events = $derived(data(overview?.events, []));
  const deadLetters = $derived(data(overview?.deadLetters, []));
  const assignment = $derived(data(overview?.assignment, []));
  const paces = $derived(data(overview?.paces, []));
  const growth = $derived(data(overview?.logGrowth, []));
  const projections = $derived([...data(overview?.projections, [])].sort((a, b) => b.bytes - a.bytes));

  // Each aggregate has one color on each chart.
  const aggregates = $derived(alphabetical([...events.map(row => row.aggregate), ...deadLetters.map(row => row.aggregate), ...assignment.map(row => row.aggregate)]));
  const color = (aggregate: string): string => aggregateColor(aggregates, aggregate);
  const eventsOn = (aggregate: string, day: string): number => events.find(row => row.aggregate === aggregate && row.day === day)?.events ?? 0;

  const grid = { left: 56, right: 12, top: 12, bottom: 28 };
  const bars = (name: string, values: (number | null)[], barColor: string) => ({ name, type: 'bar', data: values, itemStyle: { color: barColor, borderRadius: [3, 3, 0, 0] }, barMaxWidth: 18 });

  const eventsOption: EChartsCoreOption = $derived({
    grid, tooltip: { ...tooltip, trigger: 'axis' },
    xAxis: { type: 'category', data: days.map(dayLabel), ...axis, splitLine: { show: false } },
    yAxis: { type: 'value', ...axis },
    series: aggregates.map(aggregate => bars(aggregate, days.map(day => eventsOn(aggregate, day)), color(aggregate))),
  });

  // The change of each aggregate, each day, compared with the same day of the former week.
  const diffOption: EChartsCoreOption = $derived({
    grid, tooltip: { ...tooltip, trigger: 'axis', valueFormatter: (value: number | null) => value === null ? 'no events the former week' : percent(value) },
    xAxis: { type: 'category', data: days.map(dayLabel), ...axis, splitLine: { show: false } },
    yAxis: { type: 'value', ...axis, axisLabel: { ...axis.axisLabel, formatter: '{value} %' } },
    series: aggregates.map(aggregate => ({
      ...bars(aggregate, days.map((day, index) =>
      {
        const former = eventsOn(aggregate, formerDays[index] as string);
        return former ? Math.round((eventsOn(aggregate, day) - former) / former * 1000) / 10 : null;
      }), color(aggregate)),
      itemStyle: { color: color(aggregate), borderRadius: 3 },
    })),
  });

  const dlqTotal = $derived(deadLetters.reduce((sum, row) => sum + row.deadLetters, 0));
  const dlqFormerTotal = $derived(deadLetters.reduce((sum, row) => sum + row.formerDeadLetters, 0));
  const dlqRows = $derived([...deadLetters].sort((a, b) => b.deadLetters - a.deadLetters || a.aggregate.localeCompare(b.aggregate)));
  const change = (now: number, before: number): string => before ? percent((now - before) / before * 100) : '–';

  function donut(values: { name: string; value: number }[], center: string): EChartsCoreOption
  {
    return {
      tooltip: { ...tooltip, trigger: 'item' },
      graphic: [{ type: 'text', left: 'center', top: 'middle', style: { text: center, fill: '#eee', fontSize: 22, fontWeight: 700, fontFamily: 'ui-monospace, monospace' } }],
      series: [{
        type: 'pie', radius: ['58%', '82%'], avoidLabelOverlap: false, label: { show: false }, padAngle: 1,
        itemStyle: { borderRadius: 3 },
        data: values.length && values.some(value => value.value) ? values.filter(value => value.value).map(value => ({ ...value, itemStyle: { color: color(value.name) } })) : [{ name: 'none', value: 1, itemStyle: { color: '#1a1a1a' }, tooltip: { show: false } }],
      }],
    };
  }

  const dlqOption = $derived(donut(dlqRows.map(row => ({ name: row.aggregate, value: row.deadLetters })), count(dlqTotal)));
  const dlqFormerOption = $derived(donut(dlqRows.map(row => ({ name: row.aggregate, value: row.formerDeadLetters })), change(dlqTotal, dlqFormerTotal)));

  // All events, the events that at least one consumer group reacts to, and the events that
  // more than one consumer group reacts to.
  const groupsOption: EChartsCoreOption = $derived({
    grid, tooltip: { ...tooltip, trigger: 'axis' },
    xAxis: { type: 'category', data: days.map(dayLabel), ...axis, splitLine: { show: false } },
    yAxis: { type: 'value', ...axis },
    series: [
      bars('All events', days.map(day => events.filter(row => row.day === day).reduce((sum, row) => sum + row.events, 0)), '#006f7d'),
      bars('1+ consumer groups', days.map(day => events.filter(row => row.day === day).reduce((sum, row) => sum + row.eventsOneGroup, 0)), '#00a8bb'),
      bars('2+ consumer groups', days.map(day => events.filter(row => row.day === day).reduce((sum, row) => sum + row.eventsManyGroups, 0)), '#00e5ff'),
    ].map(series => ({ ...series, barMaxWidth: 28 })),
  });

  // The time to assignment sorts by p95, the slowest first.
  let sort = $state('p95');
  let descending = $state(true);
  const sortKeys: Record<string, (row: AssignmentStatistics) => string | number> = {
    aggregate: row => row.aggregate, event: row => row.event, group: row => row.consumerGroupName, p50: row => row.p50Milliseconds, p95: row => row.p95Milliseconds,
  };
  const assignmentRows = $derived([...assignment].sort((a, b) =>
  {
    const key = sortKeys[sort] as (row: AssignmentStatistics) => string | number;
    const [x, y] = [key(a), key(b)];
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return descending ? -order : order;
  }));

  const sparkline = (values: (number | null)[]): EChartsCoreOption => ({
    grid: { left: 2, right: 2, top: 3, bottom: 3 },
    xAxis: { type: 'category', show: false, data: values.map((_, index) => index) },
    yAxis: { type: 'value', show: false, min: 0 },
    series: [{ type: 'line', data: values, symbol: 'none', connectNulls: true, lineStyle: { color: '#00e5ff', width: 1.5 } }],
  });

  // ISO week number of a Monday, for the axis labels.
  function week(day: string): string
  {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 3);
    const first = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
    return `W${1 + Math.round(((date.getTime() - first.getTime()) / 86_400_000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7)}`;
  }

  const bytesAxis = { ...axis, axisLabel: { ...axis.axisLabel, formatter: (value: number) => bytes(value) } };

  const growthOption: EChartsCoreOption = $derived({
    grid: { ...grid, left: 64 }, tooltip: { ...tooltip, trigger: 'axis', valueFormatter: (value: number) => bytes(value) },
    xAxis: { type: 'category', boundaryGap: false, data: growth.map(row => week(row.week)), ...axis, splitLine: { show: false } },
    yAxis: { type: 'value', ...bytesAxis },
    series: [{ name: 'Growth', type: 'line', data: growth.map(row => row.bytes), symbol: 'circle', symbolSize: 8, lineStyle: { color: '#00e5ff', width: 2 }, itemStyle: { color: '#00e5ff' }, areaStyle: { color: 'rgba(0, 229, 255, .18)' } }],
  });

  // The database keeps no samples of the projection sizes yet (RFC 0054, database gaps), so
  // the chart has only the current sizes.
  const projectionTotal = $derived(projections.reduce((sum, row) => sum + row.bytes, 0));
  const projectionColor = (index: number): string => projectionColors[index % projectionColors.length] as string;
  const projectionOption: EChartsCoreOption = $derived({
    grid: { ...grid, left: 64 }, tooltip: { ...tooltip, trigger: 'axis', valueFormatter: (value: number) => bytes(value) },
    xAxis: { type: 'category', boundaryGap: false, data: ['now'], ...axis, splitLine: { show: false } },
    yAxis: { type: 'value', ...bytesAxis },
    series: projections.map((row, index) => ({
      name: row.name, type: 'line', stack: 'size', data: [row.bytes], symbol: 'circle', symbolSize: 8,
      lineStyle: { color: projectionColor(index), width: 2 }, itemStyle: { color: projectionColor(index) }, areaStyle: { color: projectionColor(index), opacity: .25 },
    })),
  });
</script>

<ErrorNote {error} />
{#if overview}
  <div class="rows">
    <section class="pane">
      <div class="pane-head"><span class="icon" aria-hidden="true">bar_chart</span>Events last 7 days</div>
      <div class="pane-body fill">
        <ErrorNote error={failed(overview.events)} />
        <div class="lg">{#each aggregates as aggregate (aggregate)}<span><i style:background={color(aggregate)}></i>{aggregate}</span>{/each}</div>
        <div class="box"><Chart option={eventsOption} label="Events for each aggregate, each day, last 7 days" /></div>
      </div>
    </section>
    <section class="pane">
      <div class="pane-head"><span class="icon" aria-hidden="true">donut_large</span>DLQ last 7 days</div>
      <div class="pane-body donut">
        <ErrorNote error={failed(overview.deadLetters)} />
        <div class="ring"><Chart option={dlqOption} label="DLQ last 7 days by aggregate" /></div>
        <div class="lg col">{#each dlqRows as row (row.aggregate)}<span><i style:background={color(row.aggregate)}></i>{row.aggregate}<b>{count(row.deadLetters)}</b><em>{dlqTotal ? `${Math.round(row.deadLetters / dlqTotal * 100)} %` : ''}</em></span>{/each}</div>
      </div>
    </section>
    <section class="pane">
      <div class="pane-head"><span class="icon" aria-hidden="true">compare_arrows</span>Events last 7 days - Diff from former week</div>
      <div class="pane-body fill">
        <div class="lg">{#each aggregates as aggregate (aggregate)}<span><i style:background={color(aggregate)}></i>{aggregate}</span>{/each}</div>
        <div class="box"><Chart option={diffOption} label="Change from the same day last week, in percent" /></div>
      </div>
    </section>
    <section class="pane">
      <div class="pane-head"><span class="icon" aria-hidden="true">donut_large</span>DLQ last 7 days - Diff from former week</div>
      <div class="pane-body donut">
        <div class="ring"><Chart option={dlqFormerOption} label="DLQ former week by aggregate" /></div>
        <div class="lg col">{#each dlqRows as row (row.aggregate)}<span><i style:background={color(row.aggregate)}></i>{row.aggregate}<b>{count(row.formerDeadLetters)} → {count(row.deadLetters)}</b><em class="wide">{change(row.deadLetters, row.formerDeadLetters)}</em></span>{/each}</div>
      </div>
    </section>
  </div>

  <section class="pane">
    <div class="pane-head"><span class="icon" aria-hidden="true">hub</span><span class="grow">Events and consumer groups, last 7 days</span></div>
    <div class="pane-body">
      <div class="lg"><span><i style:background="#006f7d"></i>All events</span><span><i style:background="#00a8bb"></i>1+ consumer groups</span><span><i style:background="#00e5ff"></i>2+ consumer groups</span></div>
      <Chart option={groupsOption} height="300px" label="Events, events with a consumer group, and events with more than one consumer group, each day, last 7 days" />
    </div>
  </section>

  <section class="pane">
    <div class="pane-head"><span class="icon" aria-hidden="true">timer</span><span class="grow">Time to assignment</span></div>
    <div class="pane-body">
      <ErrorNote error={failed(overview.assignment)} />
      <div class="list">
        <div class="tt head">
          <SortButton label="Aggregate" column="aggregate" {sort} {descending} onsort={(column, down) => { sort = column; descending = down; }} />
          <SortButton label="Event" column="event" {sort} {descending} onsort={(column, down) => { sort = column; descending = down; }} />
          <SortButton label="Consumer group" column="group" {sort} {descending} onsort={(column, down) => { sort = column; descending = down; }} />
          <SortButton label="p50" column="p50" {sort} {descending} align="end" onsort={(column, down) => { sort = column; descending = down; }} />
          <SortButton label="p95" column="p95" {sort} {descending} align="end" onsort={(column, down) => { sort = column; descending = down; }} />
          <span>p95, 7 days</span>
        </div>
        {#each assignmentRows as row (JSON.stringify([row.aggregate, row.event, row.consumerGroupName]))}
          <div class="tt row"><span>{row.aggregate}</span><span>{row.event}</span><span>{row.consumerGroupName}</span><span class="mono muted num">{duration(row.p50Milliseconds)}</span><span class="mono num">{duration(row.p95Milliseconds)}</span><span class="spark"><Chart option={sparkline(row.dailyP95Milliseconds)} label={`p95 of each day, ${row.aggregate} ${row.event} ${row.consumerGroupName}`} /></span></div>
        {/each}
      </div>
    </div>
  </section>

  <section class="pane">
    <div class="pane-head"><span class="icon" aria-hidden="true">speed</span><span class="grow">Pace use, last 7 days</span></div>
    <div class="pane-body">
      <ErrorNote error={failed(overview.paces)} />
      <div class="paces">
        {#each paces as pace (pace.consumerGroupName)}
          {@const use = Math.round(pace.peakEvents / pace.paceEvents * 100)}
          <div class="hb">
            <div class="hb-l"><span>{pace.consumerGroupName}</span><span class="mono muted">{pace.paceEvents} / {pace.paceSeconds} s</span></div>
            <div class="hb-t"><div style:width={`${Math.min(use, 100)}%`} title={`${pace.consumerGroupName}: peak ${use} % of the limit`}></div></div>
            <div class="hb-l"><span class="mono muted">peak</span><span class="mono">{use} %</span></div>
          </div>
        {/each}
      </div>
    </div>
  </section>

  <section class="pane">
    <div class="pane-head"><span class="icon" aria-hidden="true">database</span><span class="grow">Log growth per week</span>{#if 'data' in overview.logSize}<span class="mono total">log size <b>{bytes(overview.logSize.data.bytes)}</b></span>{/if}</div>
    <div class="pane-body">
      <ErrorNote error={failed(overview.logGrowth)} />
      <Chart option={growthOption} height="280px" label="Log growth per week" />
    </div>
  </section>

  <section class="pane">
    <div class="pane-head"><span class="icon" aria-hidden="true">table_view</span><span class="grow">Projection sizes</span><span class="mono total">total <b>{bytes(projectionTotal)}</b></span></div>
    <div class="pane-body">
      <ErrorNote error={failed(overview.projections)} />
      <div class="lg">{#each projections as row, index (row.name)}<span><i style:background={projectionColor(index)}></i>{row.name}<b class="mono muted">{bytes(row.bytes)}</b></span>{/each}</div>
      <Chart option={projectionOption} height="280px" label="Projection sizes, stacked" />
    </div>
  </section>
{/if}

<style>
  .rows { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 12px; }
  .grow { flex: 1; }
  .fill { flex: 1; }
  .box { flex: 1; min-height: 260px; display: flex; }
  .donut { align-items: center; justify-content: center; flex: 1; flex-direction: row; gap: 24px; flex-wrap: wrap; }
  .ring { width: 220px; height: 220px; }
  .lg { display: flex; flex-wrap: wrap; gap: 16px; font-size: 12px; color: #ddd; }
  .lg span { display: inline-flex; align-items: center; gap: 6px; }
  .lg i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
  .lg.col { flex-direction: column; gap: 8px; min-width: 160px; }
  .lg.col b { margin-left: auto; font-family: var(--mono); font-weight: 400; }
  .lg.col em { font-style: normal; color: var(--muted); font-family: var(--mono); width: 40px; text-align: right; }
  .lg.col em.wide { width: 56px; }
  .tt { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1.2fr) 64px 64px 120px; gap: 12px; align-items: center; padding: 0 12px; border-radius: 3px; font-size: 13px; }
  .tt.head { height: 36px; font-size: 12px; }
  .tt.row { height: 40px; background: #161616; }
  .spark { width: 120px; height: 24px; display: flex; }
  .paces { display: flex; flex-direction: column; gap: 16px; }
  .hb { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
  .hb-l { display: flex; justify-content: space-between; gap: 12px; }
  .hb-t { height: 10px; background: var(--control); border-radius: 3px; position: relative; }
  .hb-t div { height: 100%; background: var(--accent); border-radius: 3px; }
  .hb-t::after { content: ""; position: absolute; right: 0; top: -3px; bottom: -3px; width: 2px; background: var(--text); }
  .total { font-weight: 400; color: var(--muted); }
  .total b { color: var(--text); }
  @media (max-width: 900px) { .rows { grid-template-columns: minmax(0, 1fr); } }
</style>
