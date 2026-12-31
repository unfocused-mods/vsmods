// Downloads are gathered and written together, so a busy hour is a few writes and not one for each file.
import type { Db, DownloadSource } from './services.ts';

export class Counter {
  #waiting = new Map<string, number>();
  readonly #db: Db;
  constructor(db: Db) { this.#db = db; }
  add(release: number, source: DownloadSource): void {
    const k = `${release}:${source}`;
    this.#waiting.set(k, (this.#waiting.get(k) ?? 0) + 1);
  }
  async flush(): Promise<void> {
    if (!this.#waiting.size) return;
    const rows = [...this.#waiting], ids = rows.map(([k]) => Number(k.split(':')[0])), sources = rows.map(([k]) => k.split(':')[1]), counts = rows.map(([, n]) => n);
    this.#waiting.clear();
    await writeDownloads(this.#db, ids, sources as DownloadSource[], counts);
  }
}

export async function writeDownloads(db: Db, releases: number[], sources: DownloadSource[], counts: number[]): Promise<void> {
  await db.one(`with got as (select r as release_id, s as source, sum(n)::int as n from unnest($1::bigint[], $2::text[], $3::int[]) as t(r, s, n) join releases on release_id = r group by 1, 2),
    daily as (insert into download_daily (day, release_id, source, downloads) select current_date, release_id, source, n from got on conflict (day, release_id, source) do update set downloads = download_daily.downloads + excluded.downloads),
    each_release as (update releases r set downloads = r.downloads + x.n from (select release_id, sum(n) as n from got group by 1) x where x.release_id = r.release_id)
    update projects p set downloads = p.downloads + x.n from (select r.project_id, sum(g.n) as n from got g join releases r using (release_id) group by 1) x where x.project_id = p.project_id`, [releases, sources, counts]);
}
