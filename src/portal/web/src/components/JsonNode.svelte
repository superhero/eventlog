<script lang="ts">
  import JsonNode from './JsonNode.svelte';

  let { value, name, last }: { value: unknown; name?: string; last: boolean } = $props();

  const isArray = $derived(Array.isArray(value));
  const isObject = $derived(value !== null && typeof value === 'object');
  const entries = $derived(isObject ? (isArray ? (value as unknown[]).map((item, index) => [String(index), item] as const) : Object.entries(value as Record<string, unknown>)) : []);
  let open = $state(true);

  function scalar(item: unknown): { text: string; kind: string }
  {
    if (typeof item === 'string') return { text: JSON.stringify(item), kind: 's' };
    if (typeof item === 'number') return { text: String(item), kind: 'n' };
    if (typeof item === 'boolean') return { text: String(item), kind: 'b' };
    return { text: 'null', kind: 'z' };
  }
</script>

{#if isObject}
  <div class="line">
    <button type="button" class="fold" aria-label={open ? 'Fold' : 'Unfold'} aria-expanded={open} onclick={() => open = !open}><span class="icon">{open ? 'keyboard_arrow_down' : 'keyboard_arrow_right'}</span></button>{#if name !== undefined}<span class="k">{JSON.stringify(name)}</span>{': '}{/if}{isArray ? '[' : '{'}{#if !open || !entries.length}{entries.length ? ' … ' : ''}{isArray ? ']' : '}'}{last ? '' : ','}{/if}
  </div>
  {#if open && entries.length}
    <div class="nest">
      {#each entries as [key, item], index (key)}
        <JsonNode value={item} name={isArray ? undefined : key} last={index === entries.length - 1} />
      {/each}
    </div>
    <div class="line">{isArray ? ']' : '}'}{last ? '' : ','}</div>
  {/if}
{:else}
  {@const shown = scalar(value)}
  <div class="line">{#if name !== undefined}<span class="k">{JSON.stringify(name)}</span>{': '}{/if}<span class={shown.kind}>{shown.text}</span>{last ? '' : ','}</div>
{/if}

<style>
  .line { position: relative; }
  .nest { padding-left: 2ch; }
  .fold { position: absolute; left: -20px; top: 2px; width: 18px; height: 18px; padding: 0; border: 0; background: transparent; color: var(--muted); display: inline-flex; align-items: center; justify-content: center; }
  .fold .icon { font-size: 16px; }
  .k { color: #7ff3ff; }
  .s { color: #c3e88d; }
  .n { color: #f7c56b; }
  .b, .z { color: #c792ea; }
</style>
