<script lang="ts">
  import { onMount } from 'svelte';
  import { get, whenSignedOut } from './lib/api';
  import { navigate, router } from './lib/router.svelte';
  import { can, session, type SessionInfo } from './lib/session.svelte';
  import Shell from './components/Shell.svelte';
  import SignIn from './screens/SignIn.svelte';
  import Overview from './screens/Overview.svelte';
  import Aggregates from './screens/Aggregates.svelte';
  import Timeline from './screens/Timeline.svelte';
  import Consumers from './screens/Consumers.svelte';
  import DeadLetters from './screens/DeadLetters.svelte';
  import Projections from './screens/Projections.svelte';
  import Logins from './screens/Logins.svelte';
  import Profile from './screens/Profile.svelte';

  const titles: Record<string, string> = {
    '/overview': 'Overview', '/aggregates': 'Aggregates', '/timeline': 'Timeline', '/consumers': 'Consumers',
    '/dead-letters': 'Dead letters', '/projections': 'Projections', '/logins': 'Logins', '/profile': 'Profile',
  };

  // The first screen that the roles of the login allow.
  function home(info: SessionInfo): string
  {
    if (info.kind === 'logins') return '/logins';
    if (can('reader_statistics')) return '/overview';
    if (can('reader_structure')) return '/aggregates';
    if (can('reader_consumer_queue')) return '/dead-letters';
    return '/projections';
  }

  // The screens that the kind and the roles of the login allow, as in the menu of the Shell. A
  // direct link to another screen goes to the first allowed screen.
  function allowed(info: SessionInfo, path: string): boolean
  {
    if (path === '/profile') return true;
    if (info.kind === 'logins') return path === '/logins';
    switch (path)
    {
      case '/overview': return can('reader_statistics');
      case '/aggregates': return can('reader_structure');
      case '/timeline': return can('reader_aggregate');
      case '/consumers': return can('reader_structure', 'reader_consumer_queue');
      case '/dead-letters': return can('reader_consumer_queue');
      case '/projections': return true;
      default: return false;
    }
  }

  function signedIn(info: SessionInfo): void
  {
    session.current = info;
    if (!allowed(info, router.path)) navigate(home(info), true);
  }

  whenSignedOut(() =>
  {
    session.current = null;
  });

  onMount(async () =>
  {
    try
    {
      signedIn(await get<SessionInfo>('/api/session'));
    }
    catch
    {
      session.current = null;
    }
    session.loaded = true;
  });

  $effect(() =>
  {
    if (session.current && !allowed(session.current, router.path)) navigate(home(session.current), true);
  });

  // The roles of a login can change while it is signed in. Each change of screen reads them
  // again, so the menu and the actions follow the server.
  let lastPath = router.path;
  $effect(() =>
  {
    const path = router.path;
    if (path === lastPath || !session.current) return;
    lastPath = path;
    get<SessionInfo>('/api/session').then(info =>
    {
      if (session.current) signedIn(info);
    }).catch(() => undefined);
  });
</script>

{#if !session.loaded}
  <div class="loading"></div>
{:else if !session.current}
  <SignIn onsignedin={signedIn} />
{:else}
  <Shell title={titles[router.path] ?? ''}>
    <!-- The timeline reads its root once, so a jump in the history to another root makes a
         new timeline. -->
    {#key router.path === '/timeline' ? `${router.path}?${router.query}` : router.path}
      {#if router.path === '/overview'}<Overview />
      {:else if router.path === '/aggregates'}<Aggregates />
      {:else if router.path === '/timeline'}<Timeline />
      {:else if router.path === '/consumers'}<Consumers />
      {:else if router.path === '/dead-letters'}<DeadLetters />
      {:else if router.path === '/projections'}<Projections />
      {:else if router.path === '/logins'}<Logins />
      {:else if router.path === '/profile'}<Profile />
      {/if}
    {/key}
  </Shell>
{/if}

<style>
  .loading { min-height: 100vh; background: var(--frame); }
</style>
