<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message, post } from '../lib/api';
  import { alphabetical, isSystem } from '../lib/format';
  import { can, canWriteLog } from '../lib/session.svelte';
  import type { Consumer, Contract, Pace, Part, Subscription } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import PaceFields from '../components/PaceFields.svelte';
  import ConsumerGroupRow from './ConsumerGroupRow.svelte';

  // The consumer groups, with their subscriptions, paces and online consumers (RFC 0054).
  let subscriptions = $state<Subscription[]>([]);
  let paces = $state<Pace[]>([]);
  let consumers = $state<Consumer[]>([]);
  let moreConsumers = $state(false);
  let contracts = $state<Contract[]>([]);
  let errors = $state<string[]>([]);
  let search = $state('');
  let filter = $state('');

  const empty = () => ({ open: false, consumerGroupName: '', aggregate: '', event: '', version: '', pace: { limited: false, events: '', seconds: '' } });
  let form = $state(empty());
  let formError = $state<string | null>(null);
  let saving = $state(false);

  const groups = $derived(alphabetical([...subscriptions, ...paces, ...consumers].map(row => row.consumerGroupName)));
  const shown = $derived(groups.filter(group => group.includes(filter.trim().toLowerCase())));
  const domain = $derived(contracts.filter(contract => !isSystem(contract.aggregate)));
  const aggregates = $derived(['*', ...alphabetical(domain.map(contract => contract.aggregate))]);
  const events = $derived(['*', ...alphabetical(domain.filter(contract => !form.aggregate || form.aggregate === '*' || contract.aggregate === form.aggregate).map(contract => contract.event))]);
  const versions = $derived(['*', ...alphabetical(domain.filter(contract => (!form.aggregate || form.aggregate === '*' || contract.aggregate === form.aggregate) && (!form.event || form.event === '*' || contract.event === form.event))
    .flatMap(contract => [`${contract.version.split('.')[0]}.*`, contract.version]))]);

  function take<T>(part: Part<T>, fallback: T): T
  {
    if ('error' in part)
    {
      errors.push(part.error);
      return fallback;
    }
    return part.data;
  }

  async function load(): Promise<void>
  {
    try
    {
      const result = await get<{ subscriptions: Part<Subscription[]>; paces: Part<Pace[]>; consumers: Part<Consumer[]>; moreConsumers: boolean }>('/api/consumer-groups');
      errors = [];
      subscriptions = take(result.subscriptions, []);
      paces = take(result.paces, []);
      consumers = take(result.consumers, []);
      moreConsumers = result.moreConsumers;
    }
    catch (failure)
    {
      errors = [message(failure)];
    }
  }

  onMount(() =>
  {
    void load();
    if (can('reader_structure')) get<Contract[]>('/api/contracts').then(value => contracts = value).catch(() => undefined);
  });

  function reset(): void
  {
    form = empty();
    formError = null;
  }

  async function register(): Promise<void>
  {
    saving = true;
    formError = null;
    try
    {
      await post('/api/subscriptions/register', {
        consumerGroupName: form.consumerGroupName, aggregate: form.aggregate, event: form.event, version: form.version,
        pace: form.pace.limited && can('pacer_consumer_group') ? { events: form.pace.events, seconds: form.pace.seconds } : null,
      });
      reset();
      await load();
    }
    catch (failure)
    {
      formError = message(failure);
      await load();
    }
    finally
    {
      saving = false;
    }
  }
</script>

<form class="searchbar" role="search" onsubmit={event => { event.preventDefault(); filter = search; }}>
  <input class="search" type="search" placeholder="Search consumer groups" aria-label="Search consumer groups" bind:value={search} oninput={() => { if (!search) filter = ''; }} />
  <button type="submit" class="btn primary">Search<span class="icon" aria-hidden="true">search</span></button>
</form>
{#each errors as error, index (index)}<ErrorNote {error} />{/each}
<div class="list">
  {#if canWriteLog()}
    <details class="user create" bind:open={form.open}>
      <summary><span class="icon" aria-hidden="true">add_link</span><span class="grow">Register subscription</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
      <form class="body" onsubmit={event => { event.preventDefault(); void register(); }}>
        <div class="grid cols-4">
          <label class="fld">Consumer group<span class="sel"><input type="text" list="groups-all" autocomplete="off" required bind:value={form.consumerGroupName} /><span class="icon" aria-hidden="true">expand_more</span></span></label>
          <label class="fld">Aggregate<span class="sel"><input type="text" list="aggs-all" autocomplete="off" required bind:value={form.aggregate} /><span class="icon" aria-hidden="true">expand_more</span></span></label>
          <label class="fld">Event<span class="sel"><input type="text" list="events-all" autocomplete="off" required bind:value={form.event} /><span class="icon" aria-hidden="true">expand_more</span></span></label>
          <label class="fld">Version<span class="sel"><input type="text" list="versions-all" autocomplete="off" required bind:value={form.version} /><span class="icon" aria-hidden="true">expand_more</span></span></label>
        </div>
        <datalist id="groups-all">{#each groups as group (group)}<option value={group}></option>{/each}</datalist>
        <datalist id="aggs-all">{#each aggregates as value (value)}<option value={value}></option>{/each}</datalist>
        <datalist id="events-all">{#each events as value (value)}<option value={value}></option>{/each}</datalist>
        <datalist id="versions-all">{#each versions as value (value)}<option value={value}></option>{/each}</datalist>
        {#if can('pacer_consumer_group')}<PaceFields bind:pace={form.pace} />{/if}
        <ErrorNote error={formError} />
        <div class="actions">
          <span class="space"></span>
          <button type="button" class="btn" onclick={reset}>Cancel<span class="icon" aria-hidden="true">cancel</span></button>
          <button type="submit" class="btn primary" disabled={saving}>Save<span class="icon" aria-hidden="true">save</span></button>
        </div>
      </form>
    </details>
  {/if}
  {#each shown as group (group)}
    <ConsumerGroupRow {group} subscriptions={subscriptions.filter(row => row.consumerGroupName === group)} pace={paces.find(row => row.consumerGroupName === group) ?? null}
      consumers={consumers.filter(row => row.consumerGroupName === group)} onchange={load} />
  {/each}
  {#if moreConsumers}<p class="empty">The groups show the first {consumers.length.toLocaleString('en-US')} online consumers.</p>{/if}
  {#if !errors.length && !shown.length}<p class="empty">No consumer groups.</p>{/if}
</div>

<style>
  .grow { flex: 1; }
</style>
