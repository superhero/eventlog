<script lang="ts">
  // The pace of a consumer group: "No limit", or "Limited" with a limit of events in a number
  // of seconds (RFC 0054). The developer tried a switch and rejected it.
  let { pace = $bindable(), disabled = false }: { pace: { limited: boolean; events: string; seconds: string }; disabled?: boolean } = $props();
</script>

<div class="grid cols-4">
  <label class="fld">Pace<span class="sel"><select {disabled} value={pace.limited ? 'limited' : 'none'} onchange={event => pace.limited = (event.currentTarget as HTMLSelectElement).value === 'limited'}><option value="none">No limit</option><option value="limited">Limited</option></select><span class="icon" aria-hidden="true">expand_more</span></span></label>
  <label class="fld">Limit<input type="number" min="1" max="1000" step="1" disabled={disabled || !pace.limited} required={pace.limited} bind:value={pace.events} /></label>
  <label class="fld">Seconds<input type="number" min="1" max="86400" step="1" disabled={disabled || !pace.limited} required={pace.limited} bind:value={pace.seconds} /></label>
</div>
