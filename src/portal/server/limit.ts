import { HttpError } from './http.js';

// The failed sign-ins of one login from one client address in a time window. More attempts
// wait for the window to end, so a guess of passwords is slow. The key has the login, because
// behind the TLS proxy each client has the address of the proxy: one client then cannot lock
// out the other logins. Each attempt counts before the connection, so parallel attempts cannot
// pass the limit together. A successful sign-in, or a database that is not available, removes
// the count of its attempt. PostgreSQL logs each failed connection too.
const failureWindow = 5 * 60_000;
const failureLimit = 10;

export class SignInLimit
{
  // Each attempt is its own object, because parallel attempts can have the same time.
  private readonly attempts = new Map<string, { time: number }[]>();

  private recent(key: string): { time: number }[]
  {
    const now = Date.now();
    const times = (this.attempts.get(key) ?? []).filter(attempt => now - attempt.time < failureWindow);
    if (times.length) this.attempts.set(key, times);
    else this.attempts.delete(key);
    return times;
  }

  // Returns the function that removes the count of this attempt.
  begin(key: string): () => void
  {
    // Many names from many addresses must not fill the memory: drop the old keys.
    if (this.attempts.size > 10_000) for (const old of [...this.attempts.keys()]) this.recent(old);
    const times = this.recent(key);
    if (times.length >= failureLimit) throw new HttpError(429, 'too many failed sign-ins: wait 5 minutes');
    const attempt = { time: Date.now() };
    this.attempts.set(key, [...times, attempt]);
    return () =>
    {
      const left = (this.attempts.get(key) ?? []).filter(value => value !== attempt);
      if (left.length) this.attempts.set(key, left);
      else this.attempts.delete(key);
    };
  }
}
