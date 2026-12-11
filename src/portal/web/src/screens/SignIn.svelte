<script lang="ts">
  import { message, post } from '../lib/api';
  import type { SessionInfo } from '../lib/session.svelte';
  import ErrorNote from '../components/ErrorNote.svelte';

  let { onsignedin }: { onsignedin: (session: SessionInfo) => void } = $props();

  let login = $state('');
  let password = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);

  async function submit(event: SubmitEvent): Promise<void>
  {
    event.preventDefault();
    busy = true;
    error = null;
    try
    {
      const session = await post<SessionInfo>('/api/sign-in', { login, password });
      password = '';
      onsignedin(session);
    }
    catch (failure)
    {
      error = message(failure);
    }
    finally
    {
      busy = false;
    }
  }
</script>

<div class="page">
  <form class="card" onsubmit={submit}>
    <div class="bar"><h1>Sign in</h1></div>
    <div class="fields">
      <label class="lbl">Login<input class="in" type="text" autocomplete="username" required bind:value={login} /></label>
      <label class="lbl">Password<input class="in" type="password" autocomplete="current-password" required bind:value={password} /></label>
      <ErrorNote {error} />
    </div>
    <div class="bar end"><button type="submit" class="go" disabled={busy}>Sign in<span class="icon" aria-hidden="true">login</span></button></div>
  </form>
</div>

<style>
  .page { min-height: 100vh; background: var(--frame); display: flex; align-items: center; justify-content: center; padding: 48px 16px; box-sizing: border-box; }
  .card { width: 100%; max-width: 400px; background: var(--surface); border-radius: 3px; overflow: hidden; display: flex; flex-direction: column; }
  .bar { background: var(--control); height: 64px; box-sizing: border-box; padding: 0 24px; display: flex; align-items: center; }
  .bar.end { justify-content: flex-end; }
  h1 { margin: 0; font-size: 15px; font-weight: 700; }
  .fields { padding: 24px; display: flex; flex-direction: column; gap: 18px; }
  .lbl { display: flex; flex-direction: column; gap: 6px; font-size: 13px; font-weight: 600; color: #ddd; }
  .in { border: 0; color: var(--text); background: var(--control); display: block; width: 100%; box-sizing: border-box; height: 44px; padding: 0 12px; border-radius: 3px; font: inherit; font-size: 15px; }
  .go { height: 40px; padding: 0 16px; border: 0; border-radius: 3px; background: var(--accent); color: #000; font: inherit; font-weight: 700; font-size: 14px; display: inline-flex; gap: 6px; align-items: center; }
</style>
