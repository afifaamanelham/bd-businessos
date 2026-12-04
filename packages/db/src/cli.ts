import { bootstrap } from './bootstrap.js';
import { databaseUrlWithName, loadRootEnv } from './env.js';
import { migrate } from './migrate.js';
import { resetDatabase } from './reset.js';

loadRootEnv();
const command = process.argv[2];

if (command === 'bootstrap') {
  await bootstrap();
  console.log('Database roles and databases are ready.');
} else if (command === 'migrate') {
  await bootstrap();
  const url = process.env.MIGRATE_DATABASE_URL;
  if (!url) throw new Error('MIGRATE_DATABASE_URL is missing.');
  await migrate(url);
  console.log('Migrations applied.');
} else if (command === 'reset') {
  await resetDatabase();
  console.log('Shop data was cleared.');
} else if (command === 'prepare-test') {
  await bootstrap();
  const base = process.env.MIGRATE_DATABASE_URL;
  if (!base) throw new Error('MIGRATE_DATABASE_URL is missing.');
  const testUrl =
    process.env.TEST_MIGRATE_DATABASE_URL ?? databaseUrlWithName(base, 'businessos_test');
  await migrate(testUrl);
  console.log('Test database is ready.');
} else {
  console.error('Usage: tsx src/cli.ts bootstrap|migrate|reset|prepare-test');
  process.exitCode = 1;
}
