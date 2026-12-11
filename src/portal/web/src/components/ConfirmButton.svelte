<script lang="ts">
  // A removal cannot be undone. The first click asks for a second click on the same button.
  let { label, icon = 'delete', onconfirm, iconRight = false }: { label: string; icon?: string; onconfirm: () => void | Promise<void>; iconRight?: boolean } = $props();

  let asking = $state(false);
  let busy = $state(false);

  async function click(): Promise<void>
  {
    if (!asking)
    {
      asking = true;
      return;
    }
    busy = true;
    try
    {
      await onconfirm();
    }
    finally
    {
      busy = false;
      asking = false;
    }
  }
</script>

<button type="button" class="btn" class:warn={asking} disabled={busy} onblur={() => asking = false} onclick={click}>
  {#if !iconRight}<span class="icon" aria-hidden="true">{icon}</span>{/if}{asking ? `Confirm: ${label.toLowerCase()}` : label}{#if iconRight}<span class="icon" aria-hidden="true">{icon}</span>{/if}
</button>
