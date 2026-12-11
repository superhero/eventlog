<script lang="ts">
  import { onMount } from 'svelte';
  import { get, message } from '../lib/api';
  import { dateTime, delta, shortId } from '../lib/format';
  import { router } from '../lib/router.svelte';
  import type { TimelineEvent } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import JsonView from '../components/JsonView.svelte';

  // The events of one aggregate and root, the oldest first (RFC 0054).
  const aggregate = router.query.get('aggregate') ?? '';
  const root = router.query.get('root') ?? '';

  let events = $state<TimelineEvent[]>([]);
  let more = $state(false);
  let error = $state<string | null>(null);
  let search = $state('');
  let filter = $state('');

  // The search matches the event, the version, the event ID and the text of the body.
  const shown = $derived(events.filter(event =>
  {
    const text = filter.trim().toLowerCase();
    return !text || [event.event, event.version, event.eventId, JSON.stringify(event.eventBody)].some(value => value.toLowerCase().includes(text));
  }));

  onMount(async () =>
  {
    try
    {
      ({ rows: events, more } = await get<{ rows: TimelineEvent[]; more: boolean }>('/api/timeline', { aggregate, root }));
    }
    catch (failure)
    {
      error = message(failure);
    }
  });

  // The delta to the event before, in the full timeline: the search does not change it.
  const before = (event: TimelineEvent): TimelineEvent | undefined => events[events.indexOf(event) - 1];
</script>

<div><span class="chip">{aggregate}</span><span class="chip">{root}</span></div>
<form class="searchbar" role="search" onsubmit={event => { event.preventDefault(); filter = search; }}>
  <input class="search" type="search" placeholder="Search events" aria-label="Search events" bind:value={search} oninput={() => { if (!search) filter = ''; }} />
  <button type="submit" class="btn primary">Search<span class="icon" aria-hidden="true">search</span></button>
</form>
<ErrorNote {error} />
<ol class="tl cards">
  {#each shown as event (event.eventId)}
    {@const previous = before(event)}
    <li><span class="rail" aria-hidden="true"></span><details class="user">
      <summary><span class="mono when">{dateTime(event.recorded)}</span><span class="mono muted gap">{previous ? delta(previous.recorded, event.recorded) : ''}</span><span class="grow"><span class="chip">{event.event}</span><span class="chip">{event.version}</span>{#if event.deadLettered}<span class="chip hl">dead letter</span>{/if}</span><span class="mono muted" title={event.eventId}>{shortId(event.eventId)}</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
      <div class="body"><JsonView title="Event body" value={event.eventBody} /></div>
    </details></li>
  {/each}
</ol>
{#if more}<p class="empty">The timeline shows the first {events.length.toLocaleString('en-US')} events.</p>{/if}
{#if !error && !shown.length}<p class="empty">No events.</p>{/if}

<style>
  .when { flex: 0 0 150px; }
  .gap { flex: 0 0 64px; }
  .grow { flex: 1; }
</style>
