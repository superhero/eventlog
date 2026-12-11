<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message, post } from '../lib/api';
  import { generatePassword } from '../lib/password';
  import type { Login } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import PasswordField from '../components/PasswordField.svelte';
  import LoginRow from './LoginRow.svelte';

  // The logins and their permission roles. Only a login with CREATEROLE sees this screen, on
  // the logins database (RFC 0051).
  let logins = $state<Login[]>([]);
  let roles = $state<string[]>([]);
  let error = $state<string | null>(null);
  let search = $state('');
  let filter = $state('');

  const empty = () => ({ open: false, login: '', password: generatePassword(), roles: [] as string[] });
  let form = $state(empty());
  let formError = $state<string | null>(null);
  let saving = $state(false);
  // After a save, the form keeps the login and its password, so the user can still copy the
  // password. Cancel or a new open starts a new login.
  let created = $state(false);

  const shown = $derived(logins.filter(login => login.login.toLowerCase().includes(filter.trim().toLowerCase())));

  async function load(): Promise<void>
  {
    try
    {
      const result = await get<{ logins: Login[]; roles: string[] }>('/api/logins');
      logins = result.logins;
      roles = [...result.roles].sort();
      error = null;
    }
    catch (failure)
    {
      error = message(failure);
    }
  }

  onMount(load);

  function reset(): void
  {
    form = empty();
    formError = null;
    created = false;
  }

  function toggle(role: string, on: boolean): void
  {
    form.roles = on ? [...form.roles, role] : form.roles.filter(value => value !== role);
  }

  async function create(): Promise<void>
  {
    saving = true;
    formError = null;
    try
    {
      await post('/api/logins/create', { login: form.login, password: form.password, roles: form.roles });
      created = true;
      await load();
    }
    catch (failure)
    {
      formError = message(failure);
    }
    finally
    {
      saving = false;
    }
  }
</script>

<form class="searchbar" role="search" onsubmit={event => { event.preventDefault(); filter = search; }}>
  <input class="search" type="search" placeholder="Search logins" aria-label="Search logins" bind:value={search} oninput={() => { if (!search) filter = ''; }} />
  <button type="submit" class="btn primary">Search<span class="icon" aria-hidden="true">search</span></button>
</form>
<ErrorNote {error} />
<div class="list">
  <details class="user create" bind:open={form.open} ontoggle={event => { if (!(event.currentTarget as HTMLDetailsElement).open && created) reset(); }}>
    <summary><span class="icon" aria-hidden="true">person_add</span><span class="grow">Create login</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
    <form class="body" onsubmit={event => { event.preventDefault(); void create(); }}>
      <div class="grid cols-2">
        <label class="fld">Login<input type="text" autocomplete="off" spellcheck="false" required readonly={created} bind:value={form.login} /></label>
        <PasswordField label="Password" generated autocomplete="new-password" file={`${form.login || 'login'}-password.txt`} bind:value={form.password} />
      </div>
      <div class="roles">
        {#each roles as role (role)}
          <label class="sw">{role}<input type="checkbox" disabled={created} checked={form.roles.includes(role)} onchange={event => toggle(role, (event.currentTarget as HTMLInputElement).checked)} /></label>
        {/each}
      </div>
      <ErrorNote error={formError} />
      <div class="actions">
        <span class="space"></span>
        <button type="button" class="btn" onclick={reset}>Cancel<span class="icon" aria-hidden="true">cancel</span></button>
        <button type="submit" class="btn primary" disabled={saving || created}>Save<span class="icon" aria-hidden="true">save</span></button>
      </div>
    </form>
  </details>
  {#each shown as login (login.login)}
    <LoginRow {login} {roles} onchange={load} />
  {/each}
  {#if !error && !shown.length}<p class="empty">No logins.</p>{/if}
</div>

<style>
  .grow { flex: 1; }
</style>
