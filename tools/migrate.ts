// Brings a database up to date:   DATABASE_URL=postgres://... node tools/migrate.ts
import { migrate } from '../src/run/migrate.ts';
import { openPostgres } from '../src/run/postgres.ts';

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(1); }
const { db, exec, close } = openPostgres(process.env.DATABASE_URL, 1), done = await migrate(db, exec);
console.log(done.length ? done.join('\n') : 'Up to date.');
await close();
