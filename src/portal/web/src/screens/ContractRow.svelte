<script lang="ts">
  import { message, post } from '../lib/api';
  import { canWriteLog } from '../lib/session.svelte';
  import type { Contract } from '../lib/types';
  import { compareVersions } from '../lib/versions';
  import ConfirmButton from '../components/ConfirmButton.svelte';
  import ErrorNote from '../components/ErrorNote.svelte';
  import JsonView from '../components/JsonView.svelte';

  let { event, versions, onchange }: { event: string; versions: Contract[]; onchange: () => void } = $props();

  // The row shows the latest version, its format, and whether it is idempotent (RFC 0057). The tabs select another version, with
  // the latest as the default (RFC 0054).
  const sorted = $derived([...versions].sort((a, b) => compareVersions(a.version, b.version)));
  const latest = $derived(sorted[0] as Contract);
  let chosen = $state<string | null>(null);
  const selected = $derived(sorted.find(contract => contract.version === chosen) ?? latest);
  let error = $state<string | null>(null);

  async function remove(): Promise<void>
  {
    error = null;
    try
    {
      await post('/api/contracts/remove', { aggregate: selected.aggregate, event: selected.event, version: selected.version });
      chosen = null;
      onchange();
    }
    catch (failure)
    {
      error = message(failure);
    }
  }
</script>

<details class="user">
  <summary><span class="icon" aria-hidden="true">description</span><span class="name">{event}</span><span class="grow"><span class="chip">{latest.version}</span><span class="chip">{latest.format}</span>{#if latest.idempotent}<span class="chip">idempotent</span>{/if}</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
  <div class="body">
    <div role="tablist" aria-label="Versions" class="tabs">
      {#each sorted as contract, index (contract.version)}
        <button type="button" role="tab" aria-selected={contract === selected} class="tab" class:on={contract === selected} onclick={() => chosen = contract.version}>{contract.version}{#if index === 0}<span class="tag">latest</span>{/if}</button>
      {/each}
    </div>
    <div><span class="chip">{selected.format}</span>{#if selected.idempotent}<span class="chip">idempotent</span>{/if}</div>
    <JsonView title="Schema" value={selected.schema} />
    <ErrorNote {error} />
    {#if canWriteLog()}
      <div class="actions"><ConfirmButton label="Remove contract" onconfirm={remove} /></div>
    {/if}
  </div>
</details>

<style>
  .name { flex: 0 0 200px; overflow: hidden; text-overflow: ellipsis; }
  .grow { flex: 1; }
  .tabs { display: flex; gap: 2px; flex-wrap: wrap; }
  .tab { height: 32px; padding: 0 14px; border: 0; border-radius: 3px 3px 0 0; background: var(--surface); color: #aaa; font: inherit; font-weight: 700; font-size: 13px; display: inline-flex; gap: 8px; align-items: center; font-family: var(--mono); }
  .tab.on { background: var(--accent); color: #000; }
  .tag { font-family: Inter, system-ui, sans-serif; font-size: 10px; font-weight: 600; opacity: .7; }
</style>
