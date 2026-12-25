// The logins of the steps. Each login has only the client roles that its name says, so a
// step that needs another role fails with SQLSTATE 42501, as in a real application.
export const logins = {
  writer: ['writer_log'],
  publisher: ['publisher_log'],
  consumer: ['writer_log'],
  pacer: ['writer_log', 'pacer_consumer_group'],
  limiter: ['writer_log', 'limiter_consumer_group'],
  scheduler: ['publisher_log', 'scheduler_log'],
  reader: ['reader_log', 'reader_consumer_queue'],
  indexer: ['indexer_log'],
  deriver: ['deriver_log'],
  administrator: ['reader_structure', 'reader_aggregate', 'reader_statistics', 'reader_consumer_queue', 'writer_profile'],
  configurator: ['writer_setting'],
} as const;

export type Login = keyof typeof logins;
