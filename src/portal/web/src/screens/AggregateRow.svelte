<script lang="ts">
  import { get, message } from '../lib/api';
  import { count, dateTime } from '../lib/format';
  import { navigate, timelinePath } from '../lib/router.svelte';
  import { can } from '../lib/session.svelte';
  import type { Contract, Roots } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import ContractRow from './ContractRow.svelte';

  let { aggregate, contracts, onchange }: { aggregate: string; contracts: Contract[]; onchange: () => void } = $props();

  // One row for each event. The versions of an event are in the row (RFC 0054).
  const byEvent = $derived([...Map.groupBy(contracts, contract => contract.event)].sort(([a], [b]) => a.localeCompare(b)));

  // The roots are in root order, with keyset pages (RFC 0055). A page starts after the last
  // root of the page before it. The starts of the earlier pages are kept for Previous.
  const pageSize = 25;
  let open = $state(false);
  let roots = $state<Roots | null>(null);
  let error = $state<string | null>(null);
  let after = $state<string | null>(null);
  let earlier = $state<(string | null)[]>([]);

  // A fast page change can send a new request before the old answer comes. Only the answer of
  // the newest request is shown.
  let request = 0;

  async function load(): Promise<void>
  {
    const current = ++request;
    try
    {
      const answer = await get<Roots>('/api/roots', { aggregate, after: after ?? undefined, limit: pageSize });
      if (current !== request) return;
      roots = answer;
      error = null;
    }
    catch (failure)
    {
      if (current === request) error = message(failure);
    }
  }

  // The roots load when the row opens, because an aggregate can have many thousands.
  $effect(() =>
  {
    if (open && can('reader_aggregate')) void load();
  });

  function next(): void
  {
    const last = roots?.roots.at(-1);
    if (!last) return;
    earlier = [...earlier, after];
    after = last.root;
  }

  function previous(): void
  {
    after = earlier.at(-1) ?? null;
    earlier = earlier.slice(0, -1);
  }

  function go(event: MouseEvent, path: string): void
  {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    navigate(path);
  }
</script>

<details class="user" bind:open>
  <summary><span class="icon" aria-hidden="true">category</span><span class="grow">{aggregate}</span><span class="chip">{byEvent.length} {byEvent.length === 1 ? 'contract' : 'contracts'}</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
  {#if open}
    <div class="body tight">
      <p class="sec">Contracts</p>
      {#each byEvent as [event, versions] (event)}
        <ContractRow {event} {versions} {onchange} />
      {/each}
      {#if can('reader_aggregate')}
        <p class="sec">Roots</p>
        <ErrorNote {error} />
        <div class="head roots">
          <span></span><span>Root</span><span>Last event</span>
          <span>Created</span><span>Updated</span>
        </div>
        {#each roots?.roots ?? [] as root (root.root)}
          {@const path = timelinePath(aggregate, root.root)}
          <a class="item roots" href={path} onclick={event => go(event, path)}><span class="icon" aria-hidden="true">fingerprint</span><span class="mono root">{root.root}</span><span><span class="chip">{root.lastEvent}</span></span><span class="mono muted">{dateTime(root.created)}</span><span class="mono muted">{dateTime(root.updated)}</span></a>
        {/each}
        {#if roots}
          <div class="pager">
            <span class="mono">{roots.roots.length ? `${count(earlier.length * pageSize + 1)}–${count(earlier.length * pageSize + roots.roots.length)}` : 'No roots'}</span>
            <button type="button" class="btn" disabled={earlier.length === 0} onclick={previous}><span class="icon" aria-hidden="true">chevron_left</span>Previous</button>
            <button type="button" class="btn" disabled={!roots.more} onclick={next}>Next<span class="icon" aria-hidden="true">chevron_right</span></button>
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</details>

<style>
  .grow { flex: 1; }
  .tight { gap: 4px !important; }
  .roots { display: grid; grid-template-columns: 20px 120px minmax(0, 1fr) 170px 170px; gap: 12px; align-items: center; }
  a.roots { text-decoration: none; color: var(--text); font-weight: 400; }
  .root { color: var(--accent); font-weight: 700; overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 720px) { .roots { grid-template-columns: 20px minmax(0, 1fr) minmax(0, 1fr); } .roots > :nth-child(n + 4) { display: none; } }
</style>
