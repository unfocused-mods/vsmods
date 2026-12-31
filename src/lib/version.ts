// Versions as the game reads them: 1.2.3, or 1.2.3-rc.1 with dev, pre or rc.
// The key sorts as Postgres int[] and as an array here: major, minor, patch, kind, number.

export type VersionKey = [number, number, number, number, number];

const KINDS: Record<string, number> = { dev: 4, pre: 8, rc: 12 };
const FINISHED = 15;
const FORM = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-(dev|pre|rc)\.(\d{1,9}))?$/;

export function parseVersion(text: string): VersionKey | null {
  const m = FORM.exec(text);
  return m && [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? KINDS[m[4]]! : FINISHED, Number(m[5] ?? 0)];
}

export function formatVersion([major, minor, patch, kind, n]: VersionKey): string {
  const name = Object.keys(KINDS).find((k) => KINDS[k] === kind);
  return `${major}.${minor}.${patch}${name ? `-${name}.${n}` : ''}`;
}

export function compareVersions(a: VersionKey, b: VersionKey): number {
  for (let i = 0; i < 5; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

export const isFinished = (key: VersionKey): boolean => key[3] === FINISHED;
