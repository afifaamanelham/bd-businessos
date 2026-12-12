import './load-env.js';
import { assertAppRole, assertAuthRole } from '@bd/db';
import { createApp } from './app.js';
import { assertFlagsOff, config } from './config.js';

assertFlagsOff();
await assertAppRole();
await assertAuthRole();

const app = createApp();
app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
});
