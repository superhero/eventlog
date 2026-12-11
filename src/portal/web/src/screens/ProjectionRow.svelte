<script lang="ts">
  import { get, message } from '../lib/api';
  import type { Projection, ProjectionSummary } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';

  let { projection }: { projection: ProjectionSummary } = $props();

  let open = $state(false);
  let detail = $state<Projection | null>(null);
  let error = $state<string | null>(null);

  const events = $derived(detail ? new Set(detail.triggers.flatMap(trigger => trigger.events)).size : 0);

  $effect(() =>
  {
    if (open && !detail) get<Projection>('/api/projection', { name: projection.name }).then(value => detail = value).catch(failure => error = message(failure));
  });
</script>

<details class="user" bind:open>
  <!-- The query count and the p95 of a projection need samples that the database does not
       keep yet (RFC 0054, database gaps). -->
  <summary><span class="icon" aria-hidden="true">table_view</span><span class="mono name">{projection.name}</span>{#if detail && events}<span class="chip">{events} {events === 1 ? 'event' : 'events'}</span>{/if}<span class="mono w160 num">–</span><span class="mono w80 num">–</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
  {#if open}
    <div class="body tight">
      <ErrorNote {error} />
      {#if detail}
        {#if detail.description}<p class="description">{detail.description}</p>{/if}
        {#if detail.triggers.length}
          <p class="sec">Events</p>
          {#each detail.triggers as trigger (trigger.trigger)}
            <div class="item"><span class="icon" aria-hidden="true">bolt</span><span class="grow">{#if trigger.aggregate}<span class="chip">{trigger.aggregate}</span>{/if}{#each trigger.events as event (event)}<span class="chip">{event}</span>{/each}</span><span class="mono muted">{trigger.trigger}</span>{#each trigger.actions as action (action)}<span class="chip">{action}</span>{/each}</div>
          {/each}
        {/if}
        <table class="tbl"><thead><tr><th>Column</th><th>Type</th><th>Not null</th></tr></thead><tbody>
          {#each detail.columns as column (column.name)}<tr><td>{column.name}</td><td>{column.type}</td><td>{column.notNull ? 'yes' : 'no'}</td></tr>{/each}
        </tbody></table>
        {#if detail.primaryKey}
          <table class="tbl"><thead><tr><th>Primary key</th><th>Columns</th></tr></thead><tbody>
            <tr><td>{detail.primaryKey.name}</td><td>{detail.primaryKey.columns.join(', ')}</td></tr>
          </tbody></table>
        {/if}
        {#if detail.foreignKeys.length}
          <table class="tbl"><thead><tr><th>Foreign key</th><th>Columns</th><th>References</th></tr></thead><tbody>
            {#each detail.foreignKeys as key (key.name)}<tr><td>{key.name}</td><td>{key.columns.join(', ')}</td><td>{key.references}</td></tr>{/each}
          </tbody></table>
        {/if}
        {#if detail.indexes.length}
          <table class="tbl"><thead><tr><th>Index</th><th>Columns</th><th>Method</th><th>Unique</th></tr></thead><tbody>
            {#each detail.indexes as index (index.name)}<tr><td>{index.name}</td><td>{index.columns.join(', ')}</td><td>{index.method}</td><td>{index.unique ? 'yes' : 'no'}</td></tr>{/each}
          </tbody></table>
        {/if}
        {#if detail.constraints.length}
          <table class="tbl"><thead><tr><th>Constraint</th><th>Type</th><th>Definition</th></tr></thead><tbody>
            {#each detail.constraints as constraint (constraint.name)}<tr><td>{constraint.name}</td><td>{constraint.type}</td><td>{constraint.definition}</td></tr>{/each}
          </tbody></table>
        {/if}
      {/if}
    </div>
  {/if}
</details>

<style>
  .name { flex: 1; font-size: 13px; overflow: hidden; text-overflow: ellipsis; }
  .grow { flex: 1; }
  .w160 { flex: 0 0 160px; }
  .w80 { flex: 0 0 80px; }
  .tight { gap: 4px !important; }
  .description { margin: 0 0 8px; font-size: 13px; line-height: 1.5; color: #ddd; }
</style>
