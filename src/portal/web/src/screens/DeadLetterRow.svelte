<script lang="ts">
  import { get, message, post } from '../lib/api';
  import { age, dateTime, delta, shortId, uuidTime } from '../lib/format';
  import { navigate, timelinePath } from '../lib/router.svelte';
  import { can, canWriteLog } from '../lib/session.svelte';
  import type { DeadLetter, LoggedEvent } from '../lib/types';
  import ErrorNote from '../components/ErrorNote.svelte';
  import JsonView from '../components/JsonView.svelte';

  let { row, onchange }: { row: DeadLetter; onchange: () => void } = $props();

  let open = $state(false);
  let event = $state<LoggedEvent | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);

  // The steps of the queued event. The time of the publication comes from the event ID, which
  // is a UUIDv7. Unconfirmed work can be a dead letter (RFC 0057): it has no Confirmed step,
  // and the dead letter follows the assignment.
  const published = $derived(uuidTime(row.eventId).toISOString());
  const steps = $derived([
    { label: 'Published', at: published, from: null as string | null },
    { label: 'Assigned', at: row.consumerAssignedQueuedEvent, from: published },
    ...row.consumerConfirmedQueuedEvent ? [{ label: 'Confirmed', at: row.consumerConfirmedQueuedEvent, from: row.consumerAssignedQueuedEvent }] : [],
    { label: 'DLQ', at: row.consumerDeadLetteredQueuedEvent, from: row.consumerConfirmedQueuedEvent ?? row.consumerAssignedQueuedEvent },
    ...row.consumerHandledQueuedEvent ? [{ label: 'Handled', at: row.consumerHandledQueuedEvent, from: row.consumerDeadLetteredQueuedEvent }] : [],
  ]);
  const path = $derived(timelinePath(row.aggregate, row.root));

  $effect(() =>
  {
    if (open && !event && can('reader_log')) get<LoggedEvent>('/api/event', { id: row.eventId }).then(value => event = value).catch(failure => error = message(failure));
  });

  function go(click: MouseEvent): void
  {
    click.stopPropagation();
    if (click.metaKey || click.ctrlKey || click.shiftKey || click.button !== 0) return;
    click.preventDefault();
    navigate(path);
  }

  async function handle(): Promise<void>
  {
    busy = true;
    error = null;
    try
    {
      await post('/api/dead-letters/handle', { consumerGroupName: row.consumerGroupName, eventId: row.eventId });
      onchange();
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

<details class="user" bind:open>
  <summary class="dl-row"><span class="mono muted num">{age(row.consumerDeadLetteredQueuedEvent)}</span><span>{row.aggregate}</span>{#if can('reader_aggregate')}<a class="mono root" href={path} onclick={go}>{row.root}</a>{:else}<span class="mono">{row.root}</span>{/if}<span>{row.event}</span><span>{row.consumerGroupName}</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
  {#if open}
    <div class="body">
      <ol class="tl">
        {#each steps as step (step.label)}
          <li class:on={step.label === 'DLQ'}><span class="rail" aria-hidden="true"></span><div class="step">
            <span><span class="mono muted">{dateTime(step.at)}</span> <b>{step.label}</b>{#if step.from} <span class="mono muted">{delta(step.from, step.at)}</span>{/if}</span>
            {#if step.label === 'Assigned'}<span class="muted">consumer <span class="mono" title={row.consumerId}>{shortId(row.consumerId)}</span></span>{/if}
            {#if step.label === 'DLQ'}<span class="muted">the connection of the consumer closed</span>{/if}
          </div></li>
        {/each}
      </ol>
      {#if event}<JsonView title="Event body" value={event.eventBody} />{/if}
      <ErrorNote {error} />
      {#if !row.consumerHandledQueuedEvent && canWriteLog()}
        <div class="actions"><span class="space"></span><button type="button" class="btn primary" disabled={busy} onclick={handle}>Handle<span class="icon" aria-hidden="true">task_alt</span></button></div>
      {/if}
    </div>
  {/if}
</details>

<style>
  .dl-row { display: grid !important; grid-template-columns: 64px repeat(4, minmax(0, 1fr)) 20px; gap: 12px; font-weight: 400; }
  .dl-row > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .root { color: var(--accent); font-weight: 700; }
</style>
