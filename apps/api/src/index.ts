import './load-env.js';
import { assertAppRole } from '@bd/db';
import { createApp } from './app.js';
import { assertFlagsOff, config } from './config.js';

assertFlagsOff();
await assertAppRole();

const app = createApp();
app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}`);
});
