// Makes somebody a moderator or an admin:   DATABASE_URL=postgres://... node tools/role.ts NAME admin
// For the first admin of a site. After that, admins do it under /moderation. Run by .github/workflows/role.yml.
import { openPostgres } from '../src/run/postgres.ts';

const [name, role] = process.argv.slice(2);
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(1); }
if (!name || !role || !['user', 'moderator', 'admin'].includes(role)) { console.error('Usage: node tools/role.ts NAME user|moderator|admin'); process.exit(1); }
const { db, close } = openPostgres(process.env.DATABASE_URL, 1);
const u = await db.one('update users set role = $2::text::user_role where handle = $1 and deleted_at is null returning user_id', [name, role]);
await close();
if (!u) { console.error('There is no such account.'); process.exit(1); }
console.log(`Done: ${role}.`);
