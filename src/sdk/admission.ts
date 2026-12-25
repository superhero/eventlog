import { setTimeout as sleep } from 'node:timers/promises';
import type { ClientBase } from 'pg';
import { consumersConfirmWithRetry } from './routines.js';

// The SQLSTATE of a confirmation that the limit of the ongoing work refused (RFC 0069). The
// refusal stores nothing, and the work stays assigned to the consumer.
export const ongoingLimitState = '53400';

// True for the refusal of a confirmation by a limit of the ongoing work.
export function isOngoingLimitError(error: unknown): boolean
{
  return error !== null && typeof error === 'object' && (error as { code?: unknown }).code === ongoingLimitState;
}

export interface AdmissionOptions
{
  // The pause before the next try. Default 100 ms.
  pauseMilliseconds?: number;
  // Stops the wait, for example the stop signal of the helper startConsumer.
  signal?: AbortSignal;
  // Waits the time, and rejects when the signal aborts. Default: setTimeout of
  // node:timers/promises. A test gives its own clock (SOP 0021, step 2).
  wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

// Confirms an event when the limit of the ongoing work permits it. While the limit is full, it
// waits and tries again. Each try is one statement, and no statement runs during a pause, so the
// other handlers of the consumer can finalize on the same client. Thus one consumer with one slot
// cannot block itself. Another error stops the wait at once, for example SQLSTATE 55000 when the
// work went back to the group. Start the work only after the promise resolves.
export async function confirmWhenAdmitted(db: ClientBase, consumerGroupName: string, confirmedEventId: string, options: AdmissionOptions = {}): Promise<string>
{
  const pause = options.pauseMilliseconds ?? 100;
  if (!(pause > 0)) throw new RangeError(`the pause must be above 0 ms: ${pause}`);
  const wait = options.wait ?? ((milliseconds: number, signal?: AbortSignal) => sleep(milliseconds, undefined, { signal }));
  for (;;)
  {
    options.signal?.throwIfAborted();
    try
    {
      return await consumersConfirmWithRetry(db, consumerGroupName, confirmedEventId);
    }
    catch (error)
    {
      if (!isOngoingLimitError(error)) throw error;
    }
    await wait(pause, options.signal);
  }
}
