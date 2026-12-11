<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message } from '../lib/api';
  import { alphabetical, isSystem } from '../lib/format';
  import { can } from '../lib/session.svelte';
  import type { Contract, DeadLetter, Part, Subscription } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import SortButton from '../components/SortButton.svelte';
  import DeadLetterRow from './DeadLetterRow.svelte';

  // The dead letters, with filters on one row and a sort on each column. Age sorts the oldest
  // first by default (RFC 0053, RFC 0054).
  let rows = $state<DeadLetter[]>([]);
  let more = $state(false);
  let error = $state<string | null>(null);
  let group = $state('');
  let aggregate = $state('');
  let state = $state<'open' | 'handled'>('open');
  let sort = $state('dead lettered');
  let descending = $state(false);
  let groups = $state<string[]>([]);
  let aggregates = $state<string[]>([]);

  // A fast filter or sort change can send a new request before the old answer comes. Only the
  // answer of the newest request is shown.
  let request = 0;

  async function load(): Promise<void>
  {
    const current = ++request;
    try
    {
      const answer = await get<{ rows: DeadLetter[]; more: boolean }>('/api/dead-letters', { group, aggregate, state, sort, descending });
      if (current !== request) return;
      ({ rows, more } = answer);
      error = null;
    }
    catch (failure)
    {
      if (current === request) error = message(failure);
    }
  }

  $effect(() =>
  {
    void load();
  });

  // The filters list the known groups and aggregates. Without reader_structure they list the
  // values of the dead letters.
  onMount(async () =>
  {
    if (!can('reader_structure')) return;
    const [contracts, consumerGroups] = await Promise.all([
      get<Contract[]>('/api/contracts').catch(() => [] as Contract[]),
      get<{ subscriptions: Part<Subscription[]> }>('/api/consumer-groups').catch(() => null),
    ]);
    aggregates = alphabetical(contracts.map(contract => contract.aggregate).filter(name => !isSystem(name)));
    groups = consumerGroups && 'data' in consumerGroups.subscriptions ? alphabetical(consumerGroups.subscriptions.data.map(row => row.consumerGroupName)) : [];
  });

  const groupOptions = $derived(alphabetical([...groups, ...rows.map(row => row.consumerGroupName), ...group ? [group] : []]));
  const aggregateOptions = $derived(alphabetical([...aggregates, ...rows.map(row => row.aggregate), ...aggregate ? [aggregate] : []]));

  function sortBy(column: string, down: boolean): void
  {
    sort = column;
    descending = down;
  }
</script>

<div class="grid cols-4">
  <label class="fld">Consumer group<span class="sel"><select bind:value={group}><option value="">All</option>{#each groupOptions as value (value)}<option {value}>{value}</option>{/each}</select><span class="icon" aria-hidden="true">expand_more</span></span></label>
  <label class="fld">Aggregate<span class="sel"><select bind:value={aggregate}><option value="">All</option>{#each aggregateOptions as value (value)}<option {value}>{value}</option>{/each}</select><span class="icon" aria-hidden="true">expand_more</span></span></label>
  <label class="fld">State<span class="sel"><select bind:value={state}><option value="open">Open</option><option value="handled">Handled</option></select><span class="icon" aria-hidden="true">expand_more</span></span></label>
</div>
<ErrorNote {error} />
<div class="list">
  <div class="head dl-grid">
    <!-- Age sorts by the time of the dead letter: the oldest has the largest age. -->
    <SortButton label="Age" column="dead lettered" {sort} descending={!descending} onsort={(column, down) => sortBy(column, !down)} align="end" />
    <SortButton label="Aggregate" column="aggregate" {sort} {descending} onsort={sortBy} />
    <SortButton label="Root" column="root" {sort} {descending} onsort={sortBy} />
    <SortButton label="Event" column="event" {sort} {descending} onsort={sortBy} />
    <SortButton label="Consumer group" column="consumer group" {sort} {descending} onsort={sortBy} />
    <span></span>
  </div>
  {#each rows as row (JSON.stringify([row.consumerGroupName, row.eventId]))}
    <DeadLetterRow {row} onchange={load} />
  {/each}
  {#if more}<p class="empty">The list shows the first {rows.length.toLocaleString('en-US')} dead letters.</p>{/if}
  {#if !error && !rows.length}<p class="empty">No dead letters.</p>{/if}
</div>

<style>
  .dl-grid { display: grid; grid-template-columns: 64px repeat(4, minmax(0, 1fr)) 20px; gap: 12px; align-items: center; padding: 0 16px; }
</style>
