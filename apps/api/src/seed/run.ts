import '../load-env.js';
import { assertAppRole } from '@bd/db';
import { runSeed } from './seed.js';

assertAppRole()
  .then(() => runSeed())
  .then(() => {
    console.log('Demo shops are ready. Logins are listed in the README.');
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
