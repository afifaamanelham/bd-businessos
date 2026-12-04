import dotenv from 'dotenv';
import path from 'node:path';
import { findRepoRoot } from './paths.js';

/** Load the root .env file. Existing environment variables win, so CI stays in charge. */
export function loadRootEnv(): void {
  dotenv.config({ path: path.join(findRepoRoot(), '.env') });
}

/**
 * Role passwords are put into SQL, so they must be simple characters.
 * Production must set them explicitly. Local dev has an obvious placeholder.
 */
export function rolePassword(name: string, devFallback: string): string {
  const value = process.env[name];
  if (!value) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`${name} is required when NODE_ENV is production.`);
    }
    return devFallback;
  }
  if (!/^[A-Za-z0-9_]+$/.test(value)) {
    throw new Error(`${name} may only contain letters, numbers, and underscores.`);
  }
  return value;
}

export function databaseUrlWithName(url: string, database: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(database)) {
    throw new Error('Unexpected database name.');
  }
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}
