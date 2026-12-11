import assert from 'node:assert/strict';
import { Then, When } from 'quickpickle';
import * as sdk from '../../src/sdk/index.js';
import { eventName } from '../../src/config/settings.js';
import type { Login } from './logins.js';
import type { SdkWorld } from './world.js';
// The world defines the parameter type {login}, which the steps use.
import './world.js';

// The event of a key comes from the same function as the contract, so the steps follow a
// rename of a key (RFC 0058).
const change = async (world: SdkWorld, login: Login, setting: string, value: unknown) =>
{
  await world.attempt(async () => sdk.systemSettingsChangeWithRetry(await world.as(login), { event: eventName(setting), eventBody: { setting, value } }));
};

When('the {login} changes setting {string} to {int}', async (world: SdkWorld, login: Login, setting: string, value: number) =>
{
  await change(world, login, setting, value);
});

When('the {login} changes setting {string} to the text {string}', async (world: SdkWorld, login: Login, setting: string, value: string) =>
{
  await change(world, login, setting, value);
});

When('the {login} reads the settings', async (world: SdkWorld, login: Login) =>
{
  await world.attempt(async () => sdk.systemSettingsRead(await world.as(login)));
});

Then('the {login} reads setting {string} as {int}', async (world: SdkWorld, login: Login, setting: string, value: number) =>
{
  world.result();
  const settings = await sdk.systemSettingsRead(await world.as(login));
  assert.deepEqual(settings.find(entry => entry.setting === setting)?.value, value);
});
