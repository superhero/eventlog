<script lang="ts">
  import JsonNode from './JsonNode.svelte';

  // A JSON value as a tree, with a header bar: fold all, wrap and copy. Each object and array
  // has its own fold control (RFC 0054).
  let { title, value }: { title: string; value: unknown } = $props();

  let open = $state(true);
  let wrap = $state(false);
  let copied = $state(false);

  async function copy(): Promise<void>
  {
    await navigator.clipboard.writeText(JSON.stringify(value, null, 2));
    copied = true;
    setTimeout(() => copied = false, 1500);
  }

</script>

<section class="jv" aria-label={title}>
  <div class="jv-head">
    <button type="button" class="jv-act" aria-label={open ? `Fold ${title.toLowerCase()}` : `Unfold ${title.toLowerCase()}`} aria-expanded={open} onclick={() => open = !open}><span class="icon">{open ? 'keyboard_arrow_down' : 'keyboard_arrow_right'}</span></button>
    <span class="jv-title">{title}</span>
    <button type="button" class="jv-act" class:on={wrap} aria-label="Wrap lines" aria-pressed={wrap} onclick={() => wrap = !wrap}><span class="icon">format_text_wrap</span></button>
    <button type="button" class="jv-act" aria-label="Copy JSON" title={copied ? 'Copied' : 'Copy JSON'} onclick={copy}><span class="icon">{copied ? 'check' : 'file_copy'}</span></button>
  </div>
  {#if open}
    <div class="jv-tree" class:wrap>
      <JsonNode {value} last={true} />
    </div>
  {/if}
</section>

<style>
  .jv { border-radius: 3px; overflow: hidden; background: var(--content); }
  .jv-head { display: flex; align-items: center; gap: 4px; height: 40px; padding: 0 6px 0 4px; background: var(--accent); color: #000; font-size: 13px; font-weight: 700; }
  .jv-title { flex: 1; padding-left: 4px; }
  .jv-act { width: 30px; height: 30px; border: 0; border-radius: 3px; background: transparent; color: #000; display: inline-flex; align-items: center; justify-content: center; }
  .jv-act.on, .jv-act:hover { background: rgba(0, 0, 0, .12); }
  .jv-tree { padding: 10px 14px 10px 32px; font-family: var(--mono); font-size: 12px; line-height: 1.7; color: #ddd; overflow-x: auto; }
  .jv-tree :global(.line) { white-space: pre; }
  .jv-tree.wrap :global(.line) { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
