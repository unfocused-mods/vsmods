// Pictures, and the mod files that are still kept here.
import { Hono } from 'hono';
import type { App } from '../http.ts';

export const files = new Hono<App>();
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

// Their names are their checksums, so they never change and can be kept for ever.
// Only for an hour near the readers, though: one that is removed has to be gone everywhere soon.
const keepForever = { 'cache-control': 'public, max-age=31536000, immutable', 'cloudflare-cdn-cache-control': 'public, max-age=3600' };
/** Only what a mod has is served. What belongs to a locked mod or a blocked version is closed to the public. Its team and moderators still see the pictures. */
files.get('/images/:key{.+}', async (c) => {
  const s = c.get('s'), me = c.get('me'), key = c.req.param('key'), type = TYPES[key.split('.').pop() ?? '']; if (!type || !/^[a-z0-9/-]+\.[a-z]+$/.test(key)) return c.text('Image not found.', 404);
  const [f, at] = await Promise.all([s.files.open(`images/${key}`), s.db.one(`select bool_and(p.status = 'locked') as shut, bool_or(p.owner_id = $2 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.accepted_at is not null)) as team from project_images i join projects p using (project_id)
    where i.object_key = $1 or i.small = $1`, [key, me?.user_id ?? 0])]);
  const shut = !key.startsWith('avatars/') && at?.shut !== false, no = shut && !at?.team && (me?.role ?? 'user') === 'user'; if (no) await f?.body.cancel(); if (!f || no) return c.text('Image not found.', 404);
  return new Response(f.body, { headers: { 'content-type': type, 'content-length': String(f.size), ...(shut ? { 'cache-control': 'private, no-store' } : keepForever), 'content-security-policy': "default-src 'none'; sandbox" } });
});
files.get('/files/:sha/:name', async (c) => {
  const s = c.get('s'), { sha, name } = c.req.param(), key = `files/${sha}/${name}`; if (!/^[\da-f]{64}$/.test(sha) || !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(name)) return c.text('File not found.', 404);
  const [f, at] = await Promise.all([s.files.open(key), s.db.one("select bool_and(r.state = 'blocked' or p.status = 'locked') as shut from release_files f join releases r using (release_id) join projects p using (project_id) where f.object_key = $1", [key])]), shut = at?.shut !== false; if (shut) await f?.body.cancel(); if (!f || shut) return c.text('File not found.', 404);
  return new Response(f.body, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}"`, 'content-length': String(f.size), ...keepForever, 'content-security-policy': "default-src 'none'; sandbox" } });
});
