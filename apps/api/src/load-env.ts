import dotenv from 'dotenv';
import path from 'node:path';
import { findRepoRoot } from '@bd/db/paths';

// Loaded before the rest of the API so DATABASE_URL exists when Prisma starts.
dotenv.config({ path: path.join(findRepoRoot(), '.env') });
