<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message, post } from '../lib/api';
  import { generatePassword } from '../lib/password';
  import { can, session } from '../lib/session.svelte';
  import ErrorNote from '../components/ErrorNote.svelte';
  import PasswordField from '../components/PasswordField.svelte';

  // The login is the identity of the user and cannot change. The roles are read-only. The
  // user changes the own password to a generated one (RFC 0054). The name, the title and the
  // email are the last "login profile saved" event of the login (RFC 0051).
  type Profile = { name: string; title: string; email: string };
  let saved: Profile = { name: '', title: '', email: '' };
  let name = $state('');
  let title = $state('');
  let email = $state('');
  let profileError = $state<string | null>(null);
  // Saving the own profile is the capability of writer_profile (ADR C04).
  const editable = $derived(can('writer_profile'));

  function show(profile: Profile): void
  {
    saved = profile;
    ({ name, title, email } = profile);
  }

  onMount(async () =>
  {
    try
    {
      const { profile } = await get<{ profile: Profile | null }>('/api/profile');
      if (profile) show(profile);
    }
    catch (failure)
    {
      profileError = message(failure);
    }
  });

  let current = $state('');
  let password = $state(generatePassword());
  let passwordError = $state<string | null>(null);
  let passwordDone = $state(false);
  let saving = $state(false);

  async function saveProfile(): Promise<void>
  {
    profileError = null;
    try
    {
      await post('/api/profile/save', { name, title, email });
      // The stored values, as the database trimmed them.
      const { profile } = await get<{ profile: Profile | null }>('/api/profile');
      if (profile) show(profile);
    }
    catch (failure)
    {
      profileError = message(failure);
    }
  }

  async function savePassword(): Promise<void>
  {
    saving = true;
    passwordError = null;
    passwordDone = false;
    try
    {
      await post('/api/profile/password', { currentPassword: current, password });
      current = '';
      passwordDone = true;
    }
    catch (failure)
    {
      passwordError = message(failure);
    }
    finally
    {
      saving = false;
    }
  }
</script>

<section class="pane">
  <div class="pane-head"><span class="icon" aria-hidden="true">badge</span>Profile</div>
  <form class="pane-body" onsubmit={event => { event.preventDefault(); void saveProfile(); }}>
    <div class="stack">
      <label class="fld">Login<input type="text" value={session.current?.login ?? ''} disabled /></label>
      <label class="fld">Name<input type="text" autocomplete="name" bind:value={name} disabled={!editable} /></label>
      <label class="fld">Title<input type="text" autocomplete="organization-title" bind:value={title} disabled={!editable} /></label>
      <label class="fld">Email<input type="email" autocomplete="email" bind:value={email} disabled={!editable} /></label>
    </div>
    <ErrorNote error={profileError} />
    {#if editable}
    <div class="actions">
      <span class="space"></span>
      <button type="button" class="btn" onclick={() => { show(saved); profileError = null; }}>Cancel<span class="icon" aria-hidden="true">cancel</span></button>
      <button type="submit" class="btn primary">Save<span class="icon" aria-hidden="true">save</span></button>
    </div>
    {/if}
  </form>
</section>
<section class="pane">
  <div class="pane-head"><span class="icon" aria-hidden="true">verified_user</span>Roles</div>
  <div class="pane-body"><div>{#each session.current?.roles ?? [] as role (role)}<span class="chip">{role}</span>{/each}</div></div>
</section>
<section class="pane">
  <div class="pane-head"><span class="icon" aria-hidden="true">key</span>Password</div>
  <form class="pane-body" onsubmit={event => { event.preventDefault(); void savePassword(); }}>
    <!-- A hidden login field lets a password manager store the new password for this login. -->
    <input class="hidden" type="text" autocomplete="username" value={session.current?.login ?? ''} readonly tabindex="-1" aria-hidden="true" />
    <div class="stack">
      <PasswordField label="Current password" autocomplete="current-password" bind:value={current} />
      <PasswordField label="New password" generated autocomplete="new-password" file={`${session.current?.login ?? 'login'}-password.txt`} bind:value={password} />
    </div>
    <ErrorNote error={passwordError} />
    {#if passwordDone}<div class="done" role="status"><span class="icon" aria-hidden="true">check_circle</span>The password is changed.</div>{/if}
    <div class="actions">
      <button type="button" class="btn" onclick={() => { password = generatePassword(); passwordDone = false; }}><span class="icon" aria-hidden="true">autorenew</span>Generate password</button>
      <span class="space"></span>
      <button type="button" class="btn" onclick={() => { current = ''; password = generatePassword(); passwordError = null; passwordDone = false; }}>Cancel<span class="icon" aria-hidden="true">cancel</span></button>
      <button type="submit" class="btn primary" disabled={saving || !current}>Save<span class="icon" aria-hidden="true">save</span></button>
    </div>
  </form>
</section>

<style>
  .stack { display: flex; flex-direction: column; gap: 12px; max-width: 560px; }
  .hidden { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
  .done { color: var(--accent); font-size: 13px; display: flex; gap: 8px; align-items: center; }
</style>
