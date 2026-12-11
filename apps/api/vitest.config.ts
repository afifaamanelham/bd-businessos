import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
dotenv.config({ path: path.join(root, '.env') });

function namedDatabase(url: string | undefined, name: string): string {
  if (!url) return '';
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

const databaseUrl =
  process.env.TEST_DATABASE_URL || namedDatabase(process.env.DATABASE_URL, 'businessos_test');
const authUrl =
  process.env.TEST_AUTH_DATABASE_URL || namedDatabase(process.env.AUTH_DATABASE_URL, 'businessos_test');

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: './tests/global-setup.ts',
    setupFiles: ['./tests/setup.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 40_000,
    hookTimeout: 120_000,
    env: {
      NODE_ENV: 'test',
      AI_ENABLED: 'false',
      SMS_ENABLED: 'false',
      PAYMENTS_ENABLED: 'false',
      DATABASE_URL: databaseUrl,
      AUTH_DATABASE_URL: authUrl,
      WEB_ORIGIN: 'http://localhost:5173',
    },
  },
});
