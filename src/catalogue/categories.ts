import type { Db } from '../services.ts';

export interface Category { id: string; parent: string | null; section: string; title: string; art: string }
export class Categories {
  readonly all: Category[];
  constructor(all: Category[]) { this.all = all; }
  get(id: string): Category | undefined { return this.all.find((c) => c.id === id); }
  title = (id: string): string => this.get(id)?.title ?? id;
  parts(id: string): Category[] { return this.all.filter((c) => c.parent === id); }
  get top(): Category[] { return this.all.filter((c) => !c.parent); }
  get sections(): [string, Category[]][] { return [...Map.groupBy(this.top, (c) => c.section)]; }
  /** The counts of a category's parts, added to its own. */
  sum(counts: Map<string, number>): Map<string, number> {
    const out = new Map(counts);
    for (const c of this.all) if (c.parent) out.set(c.parent, (out.get(c.parent) ?? 0) + (counts.get(c.id) ?? 0));
    return out;
  }
}
// They change only with a migration, so they are read once.
const read = new WeakMap<Db, Promise<Categories>>();
export function categories(db: Db): Promise<Categories> {
  let p = read.get(db);
  if (!p) read.set(db, p = db.all<Category>('select category_id as id, parent_id as parent, section, title, art from categories order by position').then((r) => new Categories(r)));
  return p;
}
export async function gameLines(db: Db): Promise<string[]> {
  return (await db.all<{ line: string }>("select line from game_versions group by line, version_key[1:2] having version_key[1:2] >= '{1,18}' order by version_key[1:2] desc")).map((r) => r.line);
}
