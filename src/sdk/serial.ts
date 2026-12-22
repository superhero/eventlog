import type { ClientBase, CustomTypesConfig, Pool, QueryConfig, QueryResult, QueryResultRow } from 'pg';

// The SDK sends its statements on one client one after the other. A consumer gets each
// notification at once, and its handlers run at the same time on its one connection. Without
// this chain, the calls of two handlers overlap on the client: node-postgres queues them now,
// warns about it, and pg 9 removes that queue.
// - The tail of the chain of each client is in a WeakMap, so a closed client is not kept.
// - Each statement keeps its result and its error. A failed statement does not stop the chain.
// - A pool sends each statement on a free connection, so the SDK sends it at once.
// - The chain orders single statements, not calls. No statement waits for a later one, so the
//   chain adds no deadlock.
// - Statements that the application sends on the client itself, outside the SDK, are not in the
//   chain (SOP 0010).
// - A client query_timeout starts when the statement leaves the chain, so it does not count the
//   wait in the chain. Use statement_timeout to limit the time of a statement.
const tails = new WeakMap<ClientBase, Promise<void>>();

const ignore = (): void => undefined;

// A pool has counts of its connections, and a client has none. A client from pool.connect() is
// a client: it is one connection, so its statements go in the chain.
const isPool = (db: Pool | ClientBase): db is Pool => 'totalCount' in db;

export function query<R extends QueryResultRow>(db: Pool | ClientBase, text: string, values?: unknown[], types?: CustomTypesConfig): Promise<QueryResult<R>>
{
  const config: QueryConfig<unknown[]> = types ? { text, values: values ?? [], types } : { text, values: values ?? [] };
  const send = (): Promise<QueryResult<R>> => db.query<R, unknown[]>(config);
  if (isPool(db)) return send();
  const tail = tails.get(db);
  const result = tail ? tail.then(send) : send();
  // When the last statement ends, the chain is empty, and the next statement starts at once.
  const next: Promise<void> = result.then(ignore, ignore).then(() =>
  {
    if (tails.get(db) === next) tails.delete(db);
  });
  tails.set(db, next);
  return result;
}
