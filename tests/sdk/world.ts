import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
import { inject } from 'vitest';
import { After, QuickPickleWorld, defineParameterType, setWorldConstructor } from 'quickpickle';
import type { EventNotification, UnregisteredNotification } from '../../src/sdk/index.js';
import { logins, type Login } from './logins.js';

defineParameterType({ name: 'login', regexp: new RegExp(Object.keys(logins).join('|')), transformer: (login: string) => login as Login });

// The state of one scenario. The scenarios share one database, so each scenario adds its own
// suffix to its names, and the steps compare with the names after the suffix.
export class SdkWorld extends QuickPickleWorld
{
  readonly suffix = randomBytes(3).toString('hex');
  readonly notifications: EventNotification[] = [];
  readonly unregistrations: UnregisteredNotification[] = [];
  // The errors that listen gives to onError.
  readonly listenErrors: unknown[] = [];
  // The notifications of a login that listens on a channel that it guessed.
  readonly overheard: { channel: string; payload: string | undefined }[] = [];
  consumerId?: string;
  channel?: string;
  eventId?: string;
  dueAt?: Date;
  private readonly clients = new Map<Login | 'owner', pg.Client>();
  private outcome?: { value: unknown } | { error: unknown };
  private checked = true;

  // A name of this scenario: "billing" is "billing-<suffix>". A suffix keeps the white space at
  // the end, so a step can test the normalization of the name.
  name(value: string): string
  {
    return value.replace(/(\s*)$/u, `-${this.suffix}$1`);
  }

  // One connection for each login in a scenario. The consumer ID is the ID of the connection
  // of the consumer.
  async as(login: Login | 'owner'): Promise<pg.Client>
  {
    let client = this.clients.get(login);
    if (!client)
    {
      const uri = new URL(inject('databaseUri'));
      if (login !== 'owner')
      {
        uri.username = `sdk_${login}`;
        uri.password = 'qa-only';
      }
      client = new pg.Client({ connectionString: uri.toString(), statement_timeout: 30_000, lock_timeout: 5000 });
      await client.connect();
      this.clients.set(login, client);
    }
    return client;
  }

  // Keeps the result or the error of a call, for the Then steps. An error that no step checked
  // fails the next call and the end of the scenario, so a Given step cannot hide a failure.
  async attempt<T>(call: () => Promise<T>): Promise<T | undefined>
  {
    this.assertChecked();
    try
    {
      const value = await call();
      this.outcome = { value };
      return value;
    }
    catch (error)
    {
      this.outcome = { error };
      this.checked = false;
      return undefined;
    }
  }

  // Keeps the ID of an appended event, for the steps that read or confirm it. A failed append
  // clears it, so a later step does not use the ID of an earlier event.
  async append(call: () => Promise<string>): Promise<void>
  {
    this.eventId = await this.attempt(call);
  }

  assertChecked(): void
  {
    if (!this.checked && this.outcome && 'error' in this.outcome) throw this.outcome.error;
  }

  result<T>(): T
  {
    assert.ok(this.outcome, 'no call was made');
    this.assertChecked();
    return (this.outcome as { value: T }).value;
  }

  error(): Error & { code?: string }
  {
    assert.ok(this.outcome && 'error' in this.outcome, `the call did not fail: ${JSON.stringify(this.outcome)}`);
    this.checked = true;
    return this.outcome.error as Error & { code?: string };
  }

  get id(): string
  {
    assert.ok(this.eventId, 'no event was appended');
    return this.eventId;
  }

  // The first notification of the event, or of its given attempt (RFC 0057).
  async notification(eventId: string, attempt?: number): Promise<EventNotification>
  {
    const deadline = Date.now() + 10_000;
    for (;;)
    {
      const found = this.notifications.find(notification => notification.eventId === eventId && (attempt === undefined || notification.attempt === attempt));
      if (found) return found;
      assert.ok(Date.now() < deadline, `no notification of event ${eventId}`);
      await new Promise(done => setTimeout(done, 50));
    }
  }

  async unregistration(eventId: string): Promise<UnregisteredNotification>
  {
    const deadline = Date.now() + 10_000;
    for (;;)
    {
      const found = this.unregistrations.find(notification => notification.eventId === eventId);
      if (found) return found;
      assert.ok(Date.now() < deadline, `no unregistration of event ${eventId}`);
      await new Promise(done => setTimeout(done, 50));
    }
  }

  // Ends the connection of a login. The next call of the login opens a new connection.
  async disconnect(login: Login): Promise<void>
  {
    const client = this.clients.get(login);
    this.clients.delete(login);
    await client?.end();
  }

  async close(): Promise<void>
  {
    await Promise.all([...this.clients.values()].map(client => client.end()));
  }
}

setWorldConstructor(SdkWorld);

After(async (world: SdkWorld) =>
{
  try
  {
    world.assertChecked();
  }
  finally
  {
    await world.close();
  }
});
