<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message } from '../lib/api';
  import type { ProjectionSummary } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import ProjectionRow from './ProjectionRow.svelte';

  // A projection is the state of a table that defined triggers on the log derive from the
  // events (RFC 0054).
  let projections = $state<ProjectionSummary[]>([]);
  let error = $state<string | null>(null);
  let search = $state('');
  let filter = $state('');

  const shown = $derived(projections.filter(projection => projection.name.toLowerCase().includes(filter.trim().toLowerCase())));

  onMount(async () =>
  {
    try
    {
      projections = await get<ProjectionSummary[]>('/api/projections');
    }
    catch (failure)
    {
      error = message(failure);
    }
  });
</script>

<form class="searchbar" role="search" onsubmit={event => { event.preventDefault(); filter = search; }}>
  <input class="search" type="search" placeholder="Search projections" aria-label="Search projections" bind:value={search} oninput={() => { if (!search) filter = ''; }} />
  <button type="submit" class="btn primary">Search<span class="icon" aria-hidden="true">search</span></button>
</form>
<ErrorNote {error} />
<div class="list">
  <div class="cols"><span class="w20"></span><span class="grow">Projection</span><span class="w160 num">Queries, last 7 days</span><span class="w80 num">p95</span><span class="w20"></span></div>
  {#each shown as projection (projection.name)}
    <ProjectionRow {projection} />
  {/each}
  {#if !error && !shown.length}<p class="empty">No projections.</p>{/if}
</div>

<style>
  .cols { display: flex; align-items: center; gap: 12px; padding: 0 16px; font-size: 12px; font-weight: 700; color: var(--muted); }
  .grow { flex: 1; }
  .w20 { flex: 0 0 20px; }
  .w160 { flex: 0 0 160px; }
  .w80 { flex: 0 0 80px; }
</style>
