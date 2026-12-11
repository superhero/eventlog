<script lang="ts">
  import type { Snippet } from 'svelte';
  import { post } from '../lib/api';
  import { navigate, router } from '../lib/router.svelte';
  import { can, session } from '../lib/session.svelte';

  let { title, children }: { title: string; children: Snippet } = $props();

  // The menu of RFC 0054, in its order. An item shows only when the roles of the login allow
  // its screen. A login with CREATEROLE sees only Logins (RFC 0051).
  const items = $derived([
    { path: '/overview', label: 'Overview', icon: 'dashboard', show: session.current?.kind === 'event' && can('reader_statistics') },
    { path: '/aggregates', label: 'Aggregates', icon: 'category', show: session.current?.kind === 'event' && can('reader_structure') },
    { path: '/consumers', label: 'Consumers', icon: 'hub', show: session.current?.kind === 'event' && can('reader_structure', 'reader_consumer_queue') },
    { path: '/dead-letters', label: 'Dead letters', icon: 'report', show: session.current?.kind === 'event' && can('reader_consumer_queue') },
    { path: '/projections', label: 'Projections', icon: 'table_view', show: session.current?.kind === 'event' },
    { path: '/logins', label: 'Logins', icon: 'manage_accounts', show: session.current?.kind === 'logins' },
  ].filter(item => item.show));

  // The timeline belongs to the Aggregates screen.
  const selected = $derived(router.path === '/timeline' ? '/aggregates' : router.path);

  let menu: HTMLDetailsElement | undefined = $state();

  function go(event: MouseEvent, path: string): void
  {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    if (menu) menu.open = false;
    navigate(path);
  }

  async function signOut(): Promise<void>
  {
    await post('/api/sign-out').catch(() => undefined);
    session.current = null;
    navigate('/', true);
  }

  function closeMenu(event: MouseEvent): void
  {
    if (menu?.open && !menu.contains(event.target as Node)) menu.open = false;
  }
</script>

<svelte:window onclick={closeMenu} />

<div class="frame">
  <div class="side">
    <div class="brand"><span class="icon brand-icon" aria-hidden="true">receipt_long</span><span class="brand-label">eventlog</span></div>
    <nav class="nav" aria-label="Menu">
      {#each items as item (item.path)}
        <a href={item.path} class:on={selected === item.path} aria-current={selected === item.path ? 'page' : undefined} onclick={event => go(event, item.path)}><span class="icon" aria-hidden="true">{item.icon}</span><span class="label">{item.label}</span></a>
      {/each}
    </nav>
  </div>
  <div class="main">
    <header class="top">
      <h1>{title}</h1>
      <details class="usermenu" bind:this={menu}>
        <summary><span class="icon" aria-hidden="true">account_circle</span>{session.current?.login}<span class="icon chev" aria-hidden="true">expand_more</span></summary>
        <div class="drop">
          <a href="/profile" onclick={event => go(event, '/profile')}><span class="icon" aria-hidden="true">person</span><span>Profile</span></a>
          <div class="separator" role="separator"></div>
          <button type="button" onclick={signOut}><span class="icon" aria-hidden="true">logout</span><span>Sign out</span></button>
        </div>
      </details>
    </header>
    <main class="content">
      {@render children()}
    </main>
  </div>
</div>

<style>
  .frame { min-height: 100vh; background: var(--content); display: flex; flex-wrap: wrap; }
  .side { flex: 1 1 220px; max-width: 240px; background: var(--frame); display: flex; flex-direction: column; }
  .brand { height: 60px; box-sizing: border-box; display: flex; align-items: stretch; font-weight: 700; font-size: 15px; }
  .brand-icon { display: flex; align-items: center; justify-content: center; width: 44px; flex: 0 0 44px; background: var(--icon-column); }
  .brand-label { display: flex; align-items: center; padding: 0 12px; }
  .nav { flex: 1; padding: 16px 0; box-sizing: border-box; background: linear-gradient(to right, var(--icon-column) 0 44px, var(--frame) 44px); }
  .nav a { display: flex; align-items: stretch; color: #ddd; text-decoration: none; font-size: 14px; }
  .nav a .icon { display: flex; align-items: center; justify-content: center; width: 44px; flex: 0 0 44px; }
  .nav a .label { flex: 1; padding: 10px 12px; }
  .nav a.on { color: #000; }
  .nav a.on .label { background: var(--accent); }
  .nav a.on .icon { background: var(--accent-dark); }
  .main { flex: 999 1 560px; min-width: 0; display: flex; flex-direction: column; }
  .top { height: 60px; box-sizing: border-box; display: flex; gap: 12px; align-items: center; justify-content: space-between; padding: 0 24px; background: var(--frame); }
  h1 { margin: 0; font-size: 15px; font-weight: 700; }
  .usermenu { position: relative; font-size: 14px; }
  .usermenu summary { cursor: pointer; list-style: none; display: flex; gap: 6px; align-items: center; padding: 6px 10px; border-radius: 3px; }
  .usermenu summary::-webkit-details-marker { display: none; }
  .usermenu summary .chev { font-size: 18px; }
  .usermenu[open] summary .chev { transform: rotate(180deg); }
  .drop { position: absolute; right: 0; top: 100%; margin-top: 4px; min-width: 160px; background: var(--surface); border-radius: 3px; overflow: hidden; z-index: 10; }
  .drop a, .drop button { display: flex; align-items: stretch; text-decoration: none; color: var(--text); width: 100%; border: 0; padding: 0; background: transparent; font: inherit; font-weight: 700; text-align: left; }
  .drop .icon { display: flex; align-items: center; justify-content: center; width: 40px; padding: 10px 0; background: var(--control); }
  .drop span:not(.icon) { flex: 1; display: flex; align-items: center; padding: 10px 12px; }
  .drop a:hover span:not(.icon), .drop button:hover span:not(.icon) { background: var(--control); }
  .separator { height: 1px; background: var(--raised); }
  .content { padding: 24px; display: flex; flex-direction: column; gap: 12px; box-sizing: border-box; }
</style>
