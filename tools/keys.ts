// Prints a new SEAL_KEY and SIGNING_KEY. Keep both: without the first, two-factor stops working for everybody; without the second, old signatures stay valid but new ones differ.
import { newKeys } from '../src/config.ts';

for (const [k, v] of Object.entries(await newKeys())) console.log(`${k}=${v}`);
