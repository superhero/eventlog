<script lang="ts">
  let { error }: { error: string | null | undefined } = $props();
</script>

{#if error}
  <div class="error" role="alert"><span class="icon" aria-hidden="true">error</span><span>{error}</span></div>
{/if}
