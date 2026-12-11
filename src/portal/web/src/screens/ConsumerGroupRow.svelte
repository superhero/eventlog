<script lang="ts">
  import { untrack } from 'svelte';
  import { message, post } from '../lib/api';
  import { shortId } from '../lib/format';
  import { can, canWriteLog } from '../lib/session.svelte';
  import type { Consumer, Pace, Subscription } from '../lib/types';
  import ConfirmButton from '../components/ConfirmButton.svelte';
  import ErrorNote from '../components/ErrorNote.svelte';
  import PaceFields from '../components/PaceFields.svelte';

  let { group, subscriptions, pace, consumers, onchange }: { group: string; subscriptions: Subscription[]; pace: Pace | null; consumers: Consumer[]; onchange: () => void } = $props();

  const current = () => ({ limited: pace !== null, events: pace ? String(pace.paceEvents) : '', seconds: pace ? String(pace.paceSeconds) : '' });
  let paceForm = $state(current());
  let paceOpen = $state(false);
  let error = $state<string | null>(null);
  let saving = $state(false);

  // A changed pace from the server resets the fields. A reload with the same pace keeps the
  // changes that the user did not save.
  const paceKey = $derived(pace ? `${pace.paceEvents}/${pace.paceSeconds}` : '');
  $effect(() =>
  {
    void paceKey;
    untrack(() => paceForm = current());
  });

  async function run(action: () => Promise<unknown>): Promise<void>
  {
    error = null;
    try
    {
      await action();
      onchange();
    }
    catch (failure)
    {
      error = message(failure);
    }
  }

  async function savePace(): Promise<void>
  {
    saving = true;
    await run(() => post('/api/paces/set', { consumerGroupName: group, pace: paceForm.limited ? { events: paceForm.events, seconds: paceForm.seconds } : null }));
    saving = false;
  }
</script>

<details class="user">
  <summary><span class="icon" aria-hidden="true">hub</span><span class="grow">{group}</span>{#if pace && can('reader_structure')}<span class="chip">paced</span>{/if}<span class="icon chev" aria-hidden="true">expand_more</span></summary>
  <div class="body tight">
    <ErrorNote {error} />
    <!-- Without reader_structure, the subscriptions and the pace are not known. An empty pace
         would show "No limit", and a save would remove the real pace. -->
    {#if can('reader_structure')}
    <p class="sec">Subscriptions</p>
    {#each subscriptions as subscription (JSON.stringify([subscription.aggregatePattern, subscription.eventPattern, subscription.versionPattern]))}
      <div class="item"><span class="icon" aria-hidden="true">link</span><span class="grow"><span class="chip">{subscription.aggregatePattern}</span><span class="chip">{subscription.eventPattern}</span><span class="chip">{subscription.versionPattern}</span><span class="chip">{subscription.recoveryMode} / {subscription.recoveryLimit}</span></span>
        {#if canWriteLog()}<ConfirmButton label="Remove" iconRight onconfirm={() => run(() => post('/api/subscriptions/remove', { consumerGroupName: group, aggregate: subscription.aggregatePattern, event: subscription.eventPattern, version: subscription.versionPattern }))} />{/if}
      </div>
    {/each}
    <details class="user" bind:open={paceOpen}>
      <summary><span class="icon" aria-hidden="true">speed</span><span class="grow">Pace</span><span class="chip">{pace ? `${pace.paceEvents} events / ${pace.paceSeconds} s` : 'No limit'}</span><span class="icon chev" aria-hidden="true">expand_more</span></summary>
      <form class="body" onsubmit={event => { event.preventDefault(); void savePace(); }}>
        <PaceFields bind:pace={paceForm} disabled={!(can('pacer_consumer_group') && canWriteLog())} />
        {#if can('pacer_consumer_group') && canWriteLog()}
          <div class="actions">
            <span class="space"></span>
            <button type="button" class="btn" onclick={() => { paceForm = current(); paceOpen = false; }}>Cancel<span class="icon" aria-hidden="true">cancel</span></button>
            <button type="submit" class="btn primary" disabled={saving}>Save<span class="icon" aria-hidden="true">save</span></button>
          </div>
        {/if}
      </form>
    </details>
    {/if}
    {#if can('reader_consumer_queue')}
      <p class="sec">Consumers online</p>
      {#each consumers as consumer (consumer.consumerId)}
        <div class="item"><span class="icon" aria-hidden="true">memory</span><span class="mono id" title={consumer.consumerId}>{shortId(consumer.consumerId)}</span><span class="grow"><span class="chip">{consumer.pgSessionUser}</span></span>
          {#if canWriteLog()}<ConfirmButton label="Unregister" icon="logout" iconRight onconfirm={() => run(() => post('/api/consumers/unregister', { consumerGroupName: group, consumerId: consumer.consumerId }))} />{/if}
        </div>
      {/each}
      {#if !consumers.length}<p class="empty">No consumers online.</p>{/if}
    {/if}
  </div>
</details>

<style>
  .grow { flex: 1; }
  .tight { gap: 4px !important; }
  .id { flex: 0 0 180px; }
</style>
