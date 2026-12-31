// Adds new game versions and reserves the mod ids in use on the official Mod DB:   DATABASE_URL=postgres://... node tools/sync-official.ts
// The site does this itself once a day. Run it once by hand before opening a new site.
import { openPostgres } from '../src/run/postgres.ts';
import { syncOfficial } from '../src/sync.ts';

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(1); }
const { db, close } = openPostgres(process.env.DATABASE_URL, 1), official = process.env.OFFICIAL ?? 'https://mods.vintagestory.at';
const { versions, ids, names } = await syncOfficial({ db, fetch, config: { official } as never });
console.log(`${versions.length} new game versions${versions.length ? `: ${versions.join(', ')}` : ''}\n${ids} mod ids and ${names} usernames reserved`);
await close();
