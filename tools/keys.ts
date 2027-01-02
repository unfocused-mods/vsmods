// Prints a new SEAL_KEY. Keep it: without it, two-factor stops working for everybody.
import { newKeys } from '../src/config.ts';

for (const [k, v] of Object.entries(newKeys())) console.log(`${k}=${v}`);
