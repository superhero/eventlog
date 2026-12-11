<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message, post } from '../lib/api';
  import { alphabetical, isSystem } from '../lib/format';
  import { canWriteLog } from '../lib/session.svelte';
  import type { Contract } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import AggregateRow from './AggregateRow.svelte';

  // An aggregate exists only through its contracts, so the create action is "Register
  // contract" (RFC 0054). The system aggregates hold the events of the system, so the screen
  // shows only the domain aggregates.
  let contracts = $state<Contract[]>([]);
  let error = $state<string | null>(null);
  let search = $state('');
  let filter = $state('');

  let form = $state({ open: false, aggregate: '', event: '', format: 'avro', schema: '' });
  let formError = $state<string | null>(null);
  let saving = $state(false);

  const domain = $derived(contracts.filter(contract => !isSystem(contract.aggregate)));
  const aggregates = $derived(alphabetical(domain.map(contract => contract.aggregate)));
  const shown = $derived(aggregates.filter(aggregate => aggregate.includes(filter.trim().toLowerCase())));
  const events = $derived(alphabetical(domain.filter(contract => !form.aggregate || contract.aggregate === form.aggregate.trim()).map(contract => contract.event)));

  async function load(): Promise<void>
  {
    try
    {
      contracts = await get<Contract[]>('/api/contracts');
      error = null;
    }
    catch (failure)
    {
      error = message(failure);
    }
  }

  onMount(load);

  function reset(): void
  {
    form = { open: false, aggregate: '', event: '', format: 'avro', schema: '' };
    formError = null;
  }

  async function register(): Promise<void>
  {
    saving = true;
    formError = null;
    try
    {
      await post('/api/contracts/register', { aggregate: form.aggregate, event: form.event, format: form.format, schema: form.schema });
      reset();
      await load();
    }
    catch (failure)
    {
      formError = message(failure);
    }
    finally
    {
      saving = false;
    }
  }
</script>

<form class="searchbar" role="search" onsubmit={event => { event.preventDefault(); filter = search; }}>
  <input class="search" type="search" placeholder="Search aggregates" aria-label="Search aggregates" bind:value={search} oninput={() => { if (!search) filter = ''; }} />
  <button type="submit" class="btn primary">Search<span class="icon" aria-hidden="true">search</span></button>
</form>
<ErrorNote {error} />
<div class="list">
  {#if canWriteLog()}
    <details class="user create" bind:open={form.open}>
      <summary><span class="icon" aria-hidden="true">note_add</span><span class="grow">Register contract</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
      <form class="body" onsubmit={event => { event.preventDefault(); void register(); }}>
        <div class="grid cols-3">
          <label class="fld">Aggregate<span class="sel"><input type="text" list="aggregates-all" autocomplete="off" required bind:value={form.aggregate} /><span class="icon" aria-hidden="true">expand_more</span></span></label>
          <datalist id="aggregates-all">{#each aggregates as aggregate (aggregate)}<option value={aggregate}></option>{/each}</datalist>
          <label class="fld">Event<span class="sel"><input type="text" list="events-new" autocomplete="off" required bind:value={form.event} /><span class="icon" aria-hidden="true">expand_more</span></span></label>
          <datalist id="events-new">{#each events as event (event)}<option value={event}></option>{/each}</datalist>
          <label class="fld">Format<span class="sel"><select bind:value={form.format}><option value="avro">avro</option><option value="json-schema">json-schema</option></select><span class="icon" aria-hidden="true">expand_more</span></span></label>
        </div>
        <label class="fld">Schema<textarea spellcheck="false" required bind:value={form.schema}></textarea></label>
        <ErrorNote error={formError} />
        <div class="actions">
          <span class="space"></span>
          <button type="button" class="btn" onclick={reset}>Cancel<span class="icon" aria-hidden="true">cancel</span></button>
          <button type="submit" class="btn primary" disabled={saving}>Save<span class="icon" aria-hidden="true">save</span></button>
        </div>
      </form>
    </details>
  {/if}
  {#each shown as aggregate (aggregate)}
    <AggregateRow {aggregate} contracts={domain.filter(contract => contract.aggregate === aggregate)} onchange={load} />
  {/each}
  {#if !error && !shown.length}<p class="empty">No aggregates.</p>{/if}
</div>

<style>
  .grow { flex: 1; }
</style>
