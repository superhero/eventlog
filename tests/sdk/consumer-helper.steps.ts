import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import pg from 'pg';
import { After, Given, Then, When } from 'quickpickle';
import { inject } from 'vitest';
import * as sdk from '../../src/sdk/index.js';
import type { SdkWorld } from './world.js';
import './world.js';

// The steps of the consumer helper (tests/sdk/consumer-helper.feature). The test gives the
// helper its wait and its random value, so no step waits for a time and no step asserts a time
// (SOP 0021). Each step that waits for a state polls it, with a limit that only stops a hang.

interface Call
{
  notification: sdk.EventNotification;
  context: sdk.ConsumerContext;
}

interface Wait
{
  milliseconds: number;
  release: () => void;
  released: boolean;
}

type Mode = 'none' | 'finalize' | 'hold' | 'hold and fail' | 'hang' | 'long statement' | 'fail' | 'fatal';

interface HelperState
{
  consumer?: sdk.Consumer;
  start?: { error: unknown };
  mode: Mode;
  group: string;
  clients: pg.Client[];
  wrongPasswords: number;
  online: sdk.ConsumerContext[];
  calls: Call[];
  held: (Call & { release: () => void })[];
  errors: unknown[];
  waits: Wait[];
  autoRelease: boolean;
  unregistrations: Call[];
  stopping?: Promise<void>;
  stopped: boolean;
  // Set by the After hook: a handler that holds an event after this returns at once.
  releasing: boolean;
  // The connection whose createClient stops the helper, and the stop that it started.
  stopAtConnection?: number;
  // A server that accepts a connection and never answers, for the next connection of the helper,
  // and the sockets that it accepted.
  silent?: { server: Server; sockets: Socket[] };
  // The count of the waits and of the online reports when the test ended a connection.
  mark: { waits: number; online: number };
}

const states = new WeakMap<SdkWorld, HelperState>();

function helper(world: SdkWorld): HelperState
{
  let state = states.get(world);
  if (!state)
  {
    state = {
      mode: 'none',
      group: world.name('tasks'),
      clients: [],
      wrongPasswords: 0,
      online: [],
      calls: [],
      held: [],
      errors: [],
      waits: [],
      autoRelease: false,
      unregistrations: [],
      stopped: false,
      releasing: false,
      mark: { waits: 0, online: 0 },
    };
    states.set(world, state);
  }
  return state;
}

// Polls a state until it is true. The limit only stops a hang. The message shows what the test
// saw.
async function until(
  read: () => boolean | Promise<boolean>,
  message: () => string,
  milliseconds = 10_000,
): Promise<void>
{
  const deadline = Date.now() + milliseconds;
  while (!(await read()))
  {
    assert.ok(Date.now() < deadline, message());
    await new Promise(done => setTimeout(done, 50));
  }
}

function last<T>(values: T[], name: string): T
{
  const value = values.at(-1);
  assert.ok(value, `no ${name}`);
  return value;
}

const errorText = (errors: unknown[]): string =>
  JSON.stringify(
    errors.map(error =>
      error instanceof Error
        ? `${error.name}: ${error.message} ${(error as { code?: string }).code ?? ''}`
        : String(error)
    ),
  );

async function handle(
  state: HelperState,
  notification: sdk.EventNotification,
  context: sdk.ConsumerContext,
): Promise<void>
{
  const call = { notification, context };
  state.calls.push(call);
  const groups = notification.groups ?? [];
  switch (state.mode)
  {
    case 'finalize':
    {
      const work = await sdk.completeNotification(context.client, context.client, notification);
      await sdk.consumersConfirmWithRetry(context.client, state.group, work.eventId);
      await sdk.consumersFinalizeWithRetry(context.client, state.group, work.eventId);
      return;
    }
    case 'hold':
    case 'hold and fail':
    {
      assert.deepEqual(groups, [state.group]);
      await sdk.consumersConfirmWithRetry(context.client, state.group, notification.eventId);
      const released = await new Promise<boolean>(resolve =>
      {
        state.held.push({ ...call, release: () => resolve(true) });
        if (state.releasing) resolve(true);
        if (context.signal.aborted) resolve(false);
        else context.signal.addEventListener('abort', () => resolve(false), { once: true });
      });
      if (!released)
      {
        if (state.mode === 'hold and fail')
          throw new Error('the handler failed after its stop signal');
        return;
      }
      await sdk.consumersFinalizeWithRetry(context.client, state.group, notification.eventId);
      return;
    }
    // A hung handler: it confirms, and then ignores its stop signal. Only the end of the
    // scenario releases it.
    case 'hang':
      await sdk.consumersConfirmWithRetry(context.client, state.group, notification.eventId);
      await new Promise<void>(resolve =>
      {
        state.held.push({ ...call, release: resolve });
        if (state.releasing) resolve();
      });
      return;
    case 'long statement':
      await sdk.consumersConfirmWithRetry(context.client, state.group, notification.eventId);
      // Only the first attempt runs the long statement. The next attempt finalizes, so the
      // stop at the end of the scenario does not wait for it.
      if (notification.attempt === 1) await context.client.query('SELECT pg_catalog.pg_sleep (600)');
      else await sdk.consumersFinalizeWithRetry(context.client, state.group, notification.eventId);
      return;
    case 'fail':
      throw new Error('the handler failed');
    case 'fatal':
      // The error of another connection, for example a pool that has no free connection.
      throw Object.assign(new Error('sorry, too many clients already'), { severity: 'FATAL', code: '53300' });
    default:
  }
}

async function start(
  world: SdkWorld,
  state: HelperState,
  overrides: Partial<sdk.ConsumerOptions> = {},
  values: Pick<sdk.ReconnectOptions, 'baseMilliseconds' | 'capMilliseconds'> = {},
): Promise<void>
{
  const uri = new URL(inject('databaseUri'));
  uri.username = 'sdk_consumer';
  const options: sdk.ConsumerOptions = {
    createClient: () =>
    {
      const address = new URL(uri);
      address.password = state.wrongPasswords > 0 ? 'wrong' : 'qa-only';
      if (state.wrongPasswords > 0) state.wrongPasswords -= 1;
      if (state.silent) address.port = String((state.silent.server.address() as AddressInfo).port);
      if (state.silent) address.hostname = '127.0.0.1';
      const client = new pg.Client({
        ...sdk.consumerClientDefaults,
        // The helper waits for the silent server with no limit, so only the stop can end it.
        ...state.silent ? { connectionTimeoutMillis: 0 } : {},
        connectionString: address.toString(),
        statement_timeout: 30_000,
        lock_timeout: 5000,
      });
      state.clients.push(client);
      if (state.stopAtConnection === state.clients.length) state.stopping = state.consumer?.stop().then(() => void (state.stopped = true));
      return client;
    },
    groups: [state.group],
    handler: (notification, context) => handle(state, notification, context),
    onError: error => void state.errors.push(error),
    onOnline: context => void state.online.push(context),
    onUnregistered: (notification, context) =>
      void state.unregistrations.push({
        notification: notification as unknown as sdk.EventNotification,
        context,
      }),
    reconnect: {
      ...values,
      random: () => 0,
      wait: (milliseconds, signal) => new Promise<void>((resolve, reject) =>
      {
        const wait: Wait = {
          milliseconds,
          released: false,
          release: () =>
          {
            wait.released = true;
            resolve();
          },
        };
        state.waits.push(wait);
        if (state.autoRelease) wait.release();
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    },
    ...overrides,
  };
  try
  {
    state.consumer = await sdk.startConsumer(options);
  }
  catch (error)
  {
    state.start = { error };
  }
}

async function started(
  world: SdkWorld,
  mode: Mode,
  values: Pick<sdk.ReconnectOptions, 'baseMilliseconds' | 'capMilliseconds'> = {},
  overrides: Partial<sdk.ConsumerOptions> = {},
): Promise<void>
{
  const state = helper(world);
  state.mode = mode;
  await start(world, state, overrides, values);
  assert.ok(!state.start, `the helper did not start: ${errorText([state.start?.error])}`);
  assert.equal(state.online.length, 1);
}

When(
  'the test calculates the wait after {int} failures, with a random value of {float}',
  async (world: SdkWorld, failures: number, random: number) =>
  {
    await world.attempt(async () => sdk.reconnectDelay(failures, {}, () => random));
  },
);

Then('the wait is {int} milliseconds', (world: SdkWorld, milliseconds: number) =>
{
  assert.equal(world.result<number>(), milliseconds);
});

When('the helper starts with no group', async (world: SdkWorld) =>
{
  await start(world, helper(world), { groups: [] });
});

When('the helper starts with a base wait of {int}', async (world: SdkWorld, base: number) =>
{
  const state = helper(world);
  await start(world, state, {}, { baseMilliseconds: base });
});

When('the helper starts with a cap below the base wait', async (world: SdkWorld) =>
{
  await start(world, helper(world), {}, { baseMilliseconds: 200, capMilliseconds: 100 });
});

Then('the start fails with a RangeError', (world: SdkWorld) =>
{
  const error = helper(world).start?.error;
  assert.ok(
    error instanceof RangeError,
    `the start did not fail with a RangeError: ${errorText([error])}`,
  );
});

Then('the helper made no connection', (world: SdkWorld) =>
{
  assert.equal(helper(world).clients.length, 0);
});

Then('the helper made {int} connection(s)', (world: SdkWorld, count: number) =>
{
  assert.equal(helper(world).clients.length, count);
});

When('the helper starts in group {string}', async (world: SdkWorld, group: string) =>
{
  const state = helper(world);
  assert.equal(world.name(group), state.group);
  await started(world, 'none');
});

Given(
  'the helper starts in group {string}, with a handler that completes, confirms and finalizes each event',
  async (world: SdkWorld) =>
  {
    await started(world, 'finalize');
  },
);

Given(
  'the helper starts in group {string}, with a handler that holds each event',
  async (world: SdkWorld) =>
  {
    await started(world, 'hold');
  },
);

Given(
  'the helper starts in group {string}, with a handler that holds each event, and fails when its stop signal aborts',
  async (world: SdkWorld) =>
  {
    await started(world, 'hold and fail');
  },
);

Given(
  'the helper starts in group {string}, with a handler that confirms each event and then runs a long statement on its client',
  async (world: SdkWorld) =>
  {
    await started(world, 'long statement');
  },
);

Given('the helper starts in group {string}, with a handler that fails', async (world: SdkWorld) =>
{
  await started(world, 'fail');
});

Given(
  'the helper starts in group {string}, with a base wait of {int} and a cap of {int} milliseconds',
  async (world: SdkWorld, _group: string, base: number, cap: number) =>
  {
    await started(world, 'none', { baseMilliseconds: base, capMilliseconds: cap });
  },
);

When('the helper starts in group {string} with a wrong password', async (world: SdkWorld) =>
{
  const state = helper(world);
  state.wrongPasswords = 1;
  await start(world, state);
});

When('the helper starts in the reserved group {string}', async (world: SdkWorld, group: string) =>
{
  const state = helper(world);
  await start(world, state, { groups: [group] });
});

Then('the start fails with SQLSTATE {string}', (world: SdkWorld, code: string) =>
{
  const error = helper(world).start?.error as { code?: string } | undefined;
  assert.equal(
    error?.code,
    code,
    `the start did not fail with SQLSTATE ${code}: ${errorText([error])}`,
  );
});

async function processes(world: SdkWorld, state: HelperState): Promise<number>
{
  const pids = state.clients.map(client => (client as unknown as { processID?: number }).processID)
    .filter((pid): pid is number => typeof pid === 'number');
  if (!pids.length) return 0;
  const owner = await world.as('owner');
  return (await owner.query(
    'SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid = ANY ($1::INTEGER[])',
    [pids],
  )).rowCount ?? 0;
}

Then('no server process of the helper stays', async (world: SdkWorld) =>
{
  const state = helper(world);
  assert.ok(state.clients.length > 0, 'the helper made no connection');
  await until(
    async () => (await processes(world, state)) === 0,
    () => 'a server process of the helper stays',
  );
});

async function onlineConsumers(world: SdkWorld, state: HelperState): Promise<string[]>
{
  return (await sdk.consumerQueueReadConsumers(await world.as('reader'), {
    groupFilter: state.group,
  })).map(consumer => consumer.consumerId);
}

Then(
  'group {string} has one online consumer, the consumer of the helper',
  async (world: SdkWorld) =>
  {
    const state = helper(world);
    const expected = last(state.online, 'online report').consumerId;
    let seen: string[] = [];
    await until(
      async () =>
        JSON.stringify(seen = await onlineConsumers(world, state)) === JSON.stringify([expected]),
      () => `the online consumers are ${JSON.stringify(seen)}, not [${expected}]`,
    );
  },
);

Then('group {string} has no online consumer', async (world: SdkWorld) =>
{
  const state = helper(world);
  let seen: string[] = [];
  await until(
    async () => (seen = await onlineConsumers(world, state)).length === 0,
    () => `the online consumers are ${JSON.stringify(seen)}`,
  );
});

Then(
  'the helper reported the consumer as online, with a stop signal that is not aborted',
  (world: SdkWorld) =>
  {
    const context = last(helper(world).online, 'online report');
    assert.match(context.consumerId, /^[1-9][0-9]*$/u);
    assert.equal(context.signal.aborted, false);
  },
);

Then(
  'the handler gets the event with attempt {int}, the consumer ID of the helper, and its client',
  async (world: SdkWorld, attempt: number) =>
  {
    const state = helper(world);
    await until(
      () => state.calls.some(call => call.notification.eventId === world.id),
      () => 'the handler did not get the event',
    );
    const call = state.calls.find(found => found.notification.eventId === world.id);
    const online = last(state.online, 'online report');
    assert.deepEqual(
      [
        call?.notification.attempt,
        call?.context.consumerId,
        call?.context.client === online.client,
      ],
      [attempt, online.consumerId, true],
    );
  },
);

Then('the ongoing list of group {string} becomes empty', async (world: SdkWorld, group: string) =>
{
  let seen: unknown[] = [];
  await until(
    async () =>
      (seen = await sdk.consumerQueueReadOngoing(await world.as('reader'), {
        groupFilter: world.name(group),
      })).length === 0,
    () => `the ongoing list is ${JSON.stringify(seen)}`,
  );
  assert.deepEqual(helper(world).errors, []);
});

Given('the handler holds the event with attempt {int}', async (world: SdkWorld, attempt: number) =>
{
  const state = helper(world);
  await until(
    () =>
      state.held.some(call =>
        call.notification.eventId === world.id && call.notification.attempt === attempt
      ),
    () => `the handler holds no event with attempt ${attempt}: ${errorText(state.errors)}`,
  );
});

// The owner ends the server process of the current consumer. With a timeout, the call returns
// true only when the process is gone. Then the step waits for the next wait of the helper.
When('the test ends the connection of the helper', async (world: SdkWorld) =>
{
  const state = helper(world);
  const consumerId = last(state.online, 'online report').consumerId;
  state.mark = { waits: state.waits.length, online: state.online.length };
  const owner = await world.as('owner');
  const result = await owner.query<{ ended: boolean }>(
    'SELECT pg_catalog.pg_terminate_backend (a.pid, 10000) AS ended FROM connections AS c JOIN pg_catalog.pg_stat_activity AS a ON a.pid = c.pg_backend_pid AND a.backend_start = c.pg_backend_start WHERE c.connection_id = $1',
    [consumerId],
  );
  assert.deepEqual(
    result.rows.map(row => row.ended),
    [true],
    `the server process of consumer ${consumerId} did not end`,
  );
  await until(
    () => state.waits.length > state.mark.waits,
    () => `the helper does not wait to connect again: ${errorText(state.errors)}`,
  );
});

Then(
  'the stop signal of the held event aborts, with a ConsumerConnectionLostError of that consumer ID',
  async (world: SdkWorld) =>
  {
    const state = helper(world);
    const held = last(state.held, 'held event');
    await until(() => held.context.signal.aborted, () => 'the stop signal did not abort');
    const reason = held.context.signal.reason as unknown;
    assert.ok(
      reason instanceof sdk.ConsumerConnectionLostError,
      `the reason is ${errorText([reason])}`,
    );
    assert.equal(reason.consumerId, held.context.consumerId);
  },
);

Then('the helper reports that error to onError one time', (world: SdkWorld) =>
{
  const state = helper(world);
  const reason = last(state.held, 'held event').context.signal.reason as unknown;
  assert.deepEqual(state.errors, [reason], `onError got ${errorText(state.errors)}`);
});

Then(
  'the helper waits {int} milliseconds before it connects again',
  async (world: SdkWorld, milliseconds: number) =>
  {
    const state = helper(world);
    await until(() => state.waits.length > state.mark.waits, () => 'the helper does not wait');
    const wait = last(state.waits, 'wait');
    assert.deepEqual(
      [wait.milliseconds, wait.released, state.online.length],
      [milliseconds, false, state.mark.online],
    );
  },
);

When('the test lets the helper continue', (world: SdkWorld) =>
{
  last(helper(world).waits, 'wait').release();
});

When('the test lets the helper continue after each wait', async (world: SdkWorld) =>
{
  const state = helper(world);
  state.autoRelease = true;
  for (const wait of state.waits) if (!wait.released) wait.release();
  try
  {
    await until(
      () => state.online.length > state.mark.online,
      () => `the helper is not online again: ${errorText(state.errors)}`,
    );
  }
  finally
  {
    state.autoRelease = false;
  }
});

Given('the server process of the helper runs the long statement', async (world: SdkWorld) =>
{
  const state = helper(world);
  const consumerId = last(state.online, 'online report').consumerId;
  const owner = await world.as('owner');
  await until(
    async () =>
      ((await owner.query(
        "SELECT 1 FROM connections AS c JOIN pg_catalog.pg_stat_activity AS a ON a.pid = c.pg_backend_pid AND a.backend_start = c.pg_backend_start WHERE c.connection_id = $1 AND a.state = 'active' AND a.query LIKE '%pg_sleep (600)%'",
        [consumerId],
      )).rowCount ?? 0) === 1,
    () =>
      `the server process of consumer ${consumerId} does not run the long statement: ${
        errorText(state.errors)
      }`,
  );
});

Then(
  'the stop signal of the handler aborts, with a ConsumerConnectionLostError of that consumer ID',
  async (world: SdkWorld) =>
  {
    const state = helper(world);
    const call = state.calls[0];
    assert.ok(call, 'the handler got no event');
    await until(() => call.context.signal.aborted, () => 'the stop signal did not abort');
    const reason = call.context.signal.reason as unknown;
    assert.ok(
      reason instanceof sdk.ConsumerConnectionLostError,
      `the reason is ${errorText([reason])}`,
    );
    assert.equal(reason.consumerId, call.context.consumerId);
  },
);

Then('the helper is online in group {string} with a new consumer ID', async (world: SdkWorld) =>
{
  const state = helper(world);
  await until(
    () => state.online.length > state.mark.online,
    () => `the helper is not online again: ${errorText(state.errors)}`,
  );
  const ids = state.online.map(context => context.consumerId);
  assert.equal(
    new Set(ids).size,
    ids.length,
    `a consumer ID came two times: ${JSON.stringify(ids)}`,
  );
  const current = last(state.online, 'online report');
  assert.equal(current.signal.aborted, false);
  let seen: string[] = [];
  await until(
    async () => (seen = await onlineConsumers(world, state)).includes(current.consumerId),
    () => `the online consumers are ${JSON.stringify(seen)}`,
  );
});

Then('onError got only the lost connection', (world: SdkWorld) =>
{
  const { errors } = helper(world);
  assert.ok(
    errors.length === 1 && errors[0] instanceof sdk.ConsumerConnectionLostError,
    `onError got ${errorText(errors)}`,
  );
});

Then(
  'the handler gets the event with attempt {int}, the new consumer ID, and a stop signal that is not aborted',
  async (world: SdkWorld, attempt: number) =>
  {
    const state = helper(world);
    await until(
      () =>
        state.calls.some(call =>
          call.notification.eventId === world.id && call.notification.attempt === attempt
        ),
      () => `the handler did not get attempt ${attempt}: ${errorText(state.errors)}`,
    );
    const call = state.calls.find(found =>
      found.notification.eventId === world.id && found.notification.attempt === attempt
    );
    const current = last(state.online, 'online report');
    assert.deepEqual(
      [call?.context.consumerId, call?.context.signal.aborted],
      [current.consumerId, false],
    );
  },
);

// The barrier of SOP 0021, step 5: a later event, then the full list of the calls.
Then(
  'after a later event, the handler calls are attempt 1 on the first consumer, attempt 2 on the new consumer, and the later event',
  async (world: SdkWorld) =>
  {
    const state = helper(world);
    const first = world.id;
    const later = await sdk.logInsertAndQueueWithRetry(await world.as('publisher'), {
      aggregate: world.name('order'),
      root: '124',
      event: 'placed',
      version: '1.0',
      eventBody: {},
    });
    await until(
      () => state.calls.some(call => call.notification.eventId === later),
      () => 'the handler did not get the later event',
    );
    const [one, two] = state.online.map(context => context.consumerId);
    assert.deepEqual(
      state.calls.map(
        call => [call.notification.eventId, call.notification.attempt, call.context.consumerId],
      ),
      [[first, 1, one], [first, 2, two], [later, 1, two]],
    );
  },
);

Given(
  'the next {int} connections of the helper use a wrong password',
  (world: SdkWorld, count: number) =>
  {
    helper(world).wrongPasswords = count;
  },
);

Then(
  'the helper reported {int} errors with SQLSTATE {string} after the lost connection',
  (world: SdkWorld, count: number, code: string) =>
  {
    const { errors } = helper(world);
    assert.ok(
      errors[0] instanceof sdk.ConsumerConnectionLostError,
      `onError got ${errorText(errors)}`,
    );
    assert.deepEqual(
      errors.slice(1).map(error => (error as { code?: string }).code),
      Array.from({ length: count }, () => code),
      `onError got ${errorText(errors)}`,
    );
  },
);

Then(
  'the waits were {int}, {int}, {int} and {int} milliseconds',
  (world: SdkWorld, ...values: unknown[]) =>
  {
    assert.deepEqual(helper(world).waits.map(wait => wait.milliseconds), values.slice(0, 4));
  },
);

When('the application stops the helper', async (world: SdkWorld) =>
{
  const state = helper(world);
  assert.ok(state.consumer, 'the helper did not start');
  state.stopping = state.consumer.stop().then(() => void (state.stopped = true));
  await state.stopping;
});

When('the application starts to stop the helper', (world: SdkWorld) =>
{
  const state = helper(world);
  assert.ok(state.consumer, 'the helper did not start');
  state.stopping = state.consumer.stop().then(() => void (state.stopped = true));
});

Then('the stop did not end', (world: SdkWorld) =>
{
  assert.equal(helper(world).stopped, false);
});

When('the test releases the held event, and the handler finalizes it', (world: SdkWorld) =>
{
  last(helper(world).held, 'held event').release();
});

Then('the stop ends', async (world: SdkWorld) =>
{
  const state = helper(world);
  await until(() => state.stopped, () => `the stop did not end: ${errorText(state.errors)}`);
});

Then('the stop signal of the consumer is not aborted', (world: SdkWorld) =>
{
  assert.equal(last(helper(world).online, 'online report').signal.aborted, false);
});

When(
  'the writer unregisters the consumer of the helper from group {string}',
  async (world: SdkWorld) =>
  {
    const state = helper(world);
    await world.append(async () =>
      sdk.consumersUnregisterOtherWithRetry(
        await world.as('writer'),
        state.group,
        last(state.online, 'online report').consumerId,
      )
    );
  },
);

Then(
  'onUnregistered gets the unregistration, with the consumer ID and the client of the helper',
  async (world: SdkWorld) =>
  {
    const state = helper(world);
    await until(
      () => state.unregistrations.length > 0,
      () => `onUnregistered got nothing: ${errorText(state.errors)}`,
    );
    const [call] = state.unregistrations;
    const online = last(state.online, 'online report');
    const notification = call?.notification as unknown as sdk.UnregisteredNotification;
    assert.deepEqual(
      [
        notification.eventId,
        notification.consumerGroupName,
        notification.consumerId,
        call?.context.consumerId,
        call?.context.client === online.client,
      ],
      [world.id, state.group, online.consumerId, online.consumerId, true],
    );
  },
);

Then('onError gets the error of the handler', async (world: SdkWorld) =>
{
  const state = helper(world);
  await until(
    () =>
      state.errors.some(error => error instanceof Error && error.message === 'the handler failed'),
    () => `onError got ${errorText(state.errors)}`,
  );
  assert.equal(state.errors.length, 1);
});

// Releases the held events, then stops the helper, so that no connection stays. The stop also
// ends a wait of the helper.
After(async (world: SdkWorld) =>
{
  const state = states.get(world);
  if (!state) return;
  state.releasing = true;
  for (const held of state.held) held.release();
  for (const socket of state.silent?.sockets ?? []) socket.destroy();
  state.silent?.server.close();
  await state.consumer?.stop();
});

Given('the helper starts in group {string}, with a handler that fails with a fatal error of another connection', async (world: SdkWorld) =>
{
  await started(world, 'fatal');
});

Then('onError gets the fatal error of the handler, and the stop signal is not aborted', async (world: SdkWorld) =>
{
  const state = helper(world);
  await until(() => state.errors.length > 0, () => 'onError got nothing');
  assert.deepEqual(state.errors.map(error => (error as { code?: string }).code), ['53300'], `onError got ${errorText(state.errors)}`);
  assert.equal(last(state.online, 'online report').signal.aborted, false);
});

Given('the helper stops itself when it makes its next connection', (world: SdkWorld) =>
{
  const state = helper(world);
  state.stopAtConnection = state.clients.length + 1;
});

// The owner ends the server process of the consumer during the stop. No new connection
// follows, so the step does not wait for a wait of the helper.
When('the test ends the connection of the helper during the stop', async (world: SdkWorld) =>
{
  const state = helper(world);
  const consumerId = last(state.online, 'online report').consumerId;
  const owner = await world.as('owner');
  const result = await owner.query<{ ended: boolean }>('SELECT pg_catalog.pg_terminate_backend (a.pid, 10000) AS ended FROM connections AS c JOIN pg_catalog.pg_stat_activity AS a ON a.pid = c.pg_backend_pid AND a.backend_start = c.pg_backend_start WHERE c.connection_id = $1', [consumerId]);
  assert.deepEqual(result.rows.map(row => row.ended), [true], `the server process of consumer ${consumerId} did not end`);
});

Given('the helper starts in group {string}, with a handler that confirms each event and then ignores its stop signal', async (world: SdkWorld) =>
{
  await started(world, 'hang');
});

// The stop of the scenario. A second stop returns the same promise, so the state keeps the
// first one.
When('the application starts to stop the helper with a time limit of {int} milliseconds', (world: SdkWorld, timeoutMilliseconds: number) =>
{
  const state = helper(world);
  assert.ok(state.consumer, 'the helper did not start');
  const stopping = state.consumer.stop({ timeoutMilliseconds }).then(() => void (state.stopped = true));
  state.stopping ??= stopping;
});

When('the application stops the helper with a time limit of {float} milliseconds', async (world: SdkWorld, timeoutMilliseconds: number) =>
{
  const { consumer } = helper(world);
  assert.ok(consumer, 'the helper did not start');
  await world.attempt(() => consumer.stop({ timeoutMilliseconds }));
});

Then('the stop fails with a RangeError', (world: SdkWorld) =>
{
  const error = world.error();
  assert.ok(error instanceof RangeError, `the stop failed with ${errorText([error])}`);
});

Then('the stop signal of the handler aborts, with a ConsumerStopTimeoutError of {int} milliseconds', (world: SdkWorld, milliseconds: number) =>
{
  const call = last(helper(world).calls, 'handler call');
  const reason = call.context.signal.reason as unknown;
  assert.ok(reason instanceof sdk.ConsumerStopTimeoutError, `the reason is ${errorText([reason])}`);
  assert.deepEqual([reason.consumerId, reason.timeoutMilliseconds], [call.context.consumerId, milliseconds]);
});

Then('onError got only that error', (world: SdkWorld) =>
{
  const state = helper(world);
  const reason = last(state.calls, 'handler call').context.signal.reason as unknown;
  assert.equal(state.errors.length, 1, `onError got ${errorText(state.errors)}`);
  assert.equal(state.errors[0], reason);
});

Then('onError got the lost connection, and then the time limit of the stop', (world: SdkWorld) =>
{
  const { errors } = helper(world);
  assert.deepEqual(errors.map(error => (error as Error).name), ['ConsumerConnectionLostError', 'ConsumerStopTimeoutError'], `onError got ${errorText(errors)}`);
});

Then('onError got no error, and the stop signal of the held event is not aborted', (world: SdkWorld) =>
{
  const state = helper(world);
  assert.deepEqual(state.errors, [], `onError got ${errorText(state.errors)}`);
  assert.equal(last(state.held, 'held event').context.signal.aborted, false);
});

// The confirmed event is a dead letter of the consumer of the helper.
Then('the event is a dead letter of the consumer of the helper in group {string}', async (world: SdkWorld, group: string) =>
{
  const reader = await world.as('reader');
  let seen: sdk.DeadLetter[] = [];
  await until(async () => (seen = await sdk.consumerQueueReadDeadLetters(reader, { groupFilter: world.name(group) })).length > 0, () => 'the dead-letter list is empty');
  assert.deepEqual(seen.map(letter => [letter.eventId, letter.consumerId, letter.consumerConfirmedQueuedEvent instanceof Date]), [[world.id, last(helper(world).online, 'online report').consumerId, true]]);
});

Given('the next connection of the helper goes to a server that does not answer', async (world: SdkWorld) =>
{
  const sockets: Socket[] = [];
  const server = createServer(socket =>
  {
    socket.on('error', () => undefined);
    sockets.push(socket);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  helper(world).silent = { server, sockets };
});

Given('the helper waits for the answer of that server', async (world: SdkWorld) =>
{
  const { silent } = helper(world);
  await until(() => (silent?.sockets.length ?? 0) > 0, () => 'the helper did not connect to the server that does not answer');
});

When('the helper starts with a renewal after {float} events', async (world: SdkWorld, renewAfterEvents: number) =>
{
  await start(world, helper(world), { renewAfterEvents });
});

Given(/^the helper starts in group "tasks", with a renewal after (\d+) events? and a handler that (completes, confirms and finalizes each event|holds each event|confirms each event and then ignores its stop signal)$/u, async (world: SdkWorld, events: unknown, handler: string) =>
{
  const mode: Mode = handler.startsWith('completes') ? 'finalize' : handler.startsWith('holds') ? 'hold' : 'hang';
  await started(world, mode, {}, { renewAfterEvents: Number(events) });
  // A renewal ends no connection from the test, so the first online report is the mark.
  helper(world).mark = { waits: 0, online: 1 };
});

When('the publisher publishes {int} events "placed" to aggregate "order"', async (world: SdkWorld, count: number) =>
{
  const publisher = await world.as('publisher');
  for (let index = 0; index < count; index++)
  {
    await sdk.logInsertAndQueueWithRetry(publisher, { aggregate: world.name('order'), root: String(index), event: 'placed', version: '1.0', eventBody: {} });
  }
});

Then('the handler gets each of the {int} events one time', async (world: SdkWorld, count: number) =>
{
  const state = helper(world);
  const roots = (): string[] => state.calls.map(call => String(call.notification.eventId));
  await until(() => new Set(roots()).size === count, () => `the handler got ${JSON.stringify(roots())}: ${errorText(state.errors)}`);
  assert.equal(roots().length, count);
});

Then('no connection of the helper got more events than it can, and the helper made {int} connections', async (world: SdkWorld, connections: number) =>
{
  const state = helper(world);
  await until(() => state.online.length === connections, () => `the helper was online ${state.online.length} times: ${errorText(state.errors)}`);
  const counts = state.online.map(context => state.calls.filter(call => call.context.consumerId === context.consumerId).length);
  assert.deepEqual(counts, [2, 2, 1]);
  assert.equal(state.clients.length, connections);
});

Then('the helper did not wait before a connection, and onError got no error', (world: SdkWorld) =>
{
  const state = helper(world);
  assert.deepEqual([state.waits.length, state.errors], [0, []], `onError got ${errorText(state.errors)}`);
});

Then('onError got only an error with SQLSTATE {string}', (world: SdkWorld, code: string) =>
{
  const { errors } = helper(world);
  assert.deepEqual(errors.map(error => (error as { code?: string }).code), [code], `onError got ${errorText(errors)}`);
});
