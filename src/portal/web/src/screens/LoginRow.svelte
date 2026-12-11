<script lang="ts">
  import { message, post } from '../lib/api';
  import { generatePassword } from '../lib/password';
  import { session } from '../lib/session.svelte';
  import type { Login } from '../lib/types';
  import ConfirmButton from '../components/ConfirmButton.svelte';
  import ErrorNote from '../components/ErrorNote.svelte';
  import PasswordField from '../components/PasswordField.svelte';

  let { login, roles, onchange }: { login: Login; roles: string[]; onchange: () => void } = $props();

  let open = $state(false);
  let chosen = $state<string[]>([]);
  let password = $state('');
  // The password that the last save set. It stays visible, so the user can still copy it, and
  // a second save does not send it again.
  let saved = $state('');
  let error = $state<string | null>(null);
  let saving = $state(false);

  function reset(): void
  {
    chosen = [...login.roles];
    password = '';
    saved = '';
    error = null;
  }

  function toggle(role: string, on: boolean): void
  {
    chosen = on ? [...chosen, role] : chosen.filter(value => value !== role);
  }

  async function run(action: () => Promise<unknown>): Promise<void>
  {
    saving = true;
    error = null;
    try
    {
      await action();
      saved = password;
      onchange();
    }
    catch (failure)
    {
      error = message(failure);
      onchange();
    }
    finally
    {
      saving = false;
    }
  }

  const save = () => run(() => post('/api/logins/update', {
    login: login.login,
    grant: chosen.filter(role => !login.roles.includes(role)),
    revoke: login.roles.filter(role => !chosen.includes(role)),
    password: password === saved ? '' : password,
  }));
</script>

<!-- The switches start from the current roles when the row opens. A reload of the list does
     not reset an open row, so its error and its changes stay. -->
<details class="user" bind:open ontoggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) reset(); }}>
  <summary><span class="icon" aria-hidden="true">person</span><span class="name">{login.login}</span><span class="grow">{#each login.roles as role (role)}<span class="chip">{role}</span>{/each}</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
  {#if open}
    <form class="body" onsubmit={event => { event.preventDefault(); void save(); }}>
      <div class="roles">
        {#each roles as role (role)}
          <label class="sw">{role}<input type="checkbox" checked={chosen.includes(role)} onchange={event => toggle(role, (event.currentTarget as HTMLInputElement).checked)} /></label>
        {/each}
      </div>
      {#if password}
        <div class="grid cols-2"><PasswordField label="New password" generated autocomplete="new-password" file={`${login.login}-password.txt`} bind:value={password} /></div>
      {/if}
      <ErrorNote {error} />
      <div class="actions">
        {#if login.login !== session.current?.login}<button type="button" class="btn" onclick={() => password = generatePassword()}><span class="icon" aria-hidden="true">autorenew</span>Generate password</button>{/if}
        <ConfirmButton label="Remove login" onconfirm={() => run(() => post('/api/logins/remove', { login: login.login }))} />
        <span class="space"></span>
        <button type="button" class="btn" onclick={() => { reset(); open = false; }}>Cancel<span class="icon" aria-hidden="true">cancel</span></button>
        <button type="submit" class="btn primary" disabled={saving}>Save<span class="icon" aria-hidden="true">save</span></button>
      </div>
    </form>
  {/if}
</details>

<style>
  .name { flex: 0 0 160px; overflow: hidden; text-overflow: ellipsis; }
  .grow { flex: 1; }
</style>
