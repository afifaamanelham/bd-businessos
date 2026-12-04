import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Create roles if needed and migrate the test database. */
export default function setup(): void {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  execSync('pnpm --filter @bd/db exec tsx src/cli.ts prepare-test', {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
}
