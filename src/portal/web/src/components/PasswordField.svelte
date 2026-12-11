<script lang="ts">
  import { downloadText } from '../lib/password';

  // A password is hidden until the user clicks the eye button. A generated password also has
  // copy and download (RFC 0054).
  let { label, value = $bindable(''), generated = false, autocomplete, file = 'password.txt' }: {
    label: string;
    value?: string;
    generated?: boolean;
    autocomplete: string;
    file?: string;
  } = $props();

  // The buttons are outside the label, so the name of the field is only its label.
  const id = $props.id();

  let shown = $state(false);
  let copied = $state(false);

  async function copy(): Promise<void>
  {
    await navigator.clipboard.writeText(value);
    copied = true;
    setTimeout(() => copied = false, 1500);
  }
</script>

<div class="fld"><label for={id}>{label}</label><span class="gen" class:eye={!generated}>
  <input {id} type={shown ? 'text' : 'password'} bind:value readonly={generated} {autocomplete} spellcheck="false" />
  <span class="acts">
    {#if generated}
      <button type="button" aria-label="Copy password" title={copied ? 'Copied' : 'Copy password'} onclick={copy}><span class="icon">{copied ? 'check' : 'file_copy'}</span></button>
      <button type="button" aria-label="Download password" title="Download password" onclick={() => downloadText(file, value)}><span class="icon">download</span></button>
    {/if}
    <button type="button" aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown} onclick={() => shown = !shown}><span class="icon">{shown ? 'visibility_off' : 'visibility'}</span></button>
  </span>
</span></div>

<style>
  .gen { position: relative; display: flex; }
  .gen input { flex: 1; min-width: 0; padding-right: 104px; font-family: var(--mono); font-size: 12px; }
  .gen.eye input { padding-right: 40px; font-family: inherit; font-size: 14px; }
  .acts { position: absolute; right: 4px; top: 4px; display: flex; gap: 2px; }
  .acts button { width: 28px; height: 28px; border: 0; border-radius: 3px; background: transparent; color: var(--muted); display: inline-flex; align-items: center; justify-content: center; }
  .acts button:hover { color: var(--text); }
</style>
