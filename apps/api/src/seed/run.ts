// This file must not import the database at the top.
// ESM hoists imports, so a production check after an import would be too late.

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to load demo shops when NODE_ENV is production.');
  process.exit(1);
}

await import('../load-env.js');
const { assertAppRole } = await import('@bd/db');
const { runSeed } = await import('./seed.js');

assertAppRole()
  .then(() => runSeed())
  .then(() => {
    console.log('Demo shops are ready. Logins are listed in the README.');
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
