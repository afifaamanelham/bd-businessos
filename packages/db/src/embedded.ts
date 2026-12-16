import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { loadRootEnv } from './env.js';
import { findRepoRoot } from './paths.js';

/**
 * Start Postgres without Docker.
 * Leave this process running while you use the app.
 */
loadRootEnv();

const port = Number(process.env.EMBEDDED_PG_PORT ?? 5432);
const dataDir = path.resolve(findRepoRoot(), process.env.EMBEDDED_PG_DATA ?? '.pgdata');

const server = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: true,
  initdbFlags: ['--encoding=UTF8'],
});
async function main(): Promise<void> {
  try {
    await server.initialise();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already|exist/i.test(message)) throw error;
  }

  await server.start();
  console.log(`Embedded Postgres is listening on port ${port}.`);
  console.log('Keep this window open.');
  console.log('In another terminal: pnpm db:setup && pnpm db:seed && pnpm dev');

  const stop = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    void stop();
  });
  process.on('SIGTERM', () => {
    void stop();
  });

  // Stay alive even if the database process does not hold the event loop.
  await new Promise(() => undefined);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
