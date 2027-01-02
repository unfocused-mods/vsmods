// What the site needs from the machine it runs on. Node and Cloudflare Workers each supply these; nothing else differs.

export type Row = Record<string, any>;

export interface Db {
  all<T = Row>(sql: string, args?: unknown[]): Promise<T[]>;
  one<T = Row>(sql: string, args?: unknown[]): Promise<T | undefined>;
  /** Everything in `work` happens, or none of it. */
  tx<T>(work: (db: Db) => Promise<T>): Promise<T>;
}

export interface Files {
  /** Stores the body as it arrives. Throws TooLarge once it passes `max` bytes, and keeps nothing. */
  put(key: string, body: ReadableStream<Uint8Array> | Uint8Array, max: number, size?: number): Promise<{ size: number; sha256: Uint8Array }>;
  /** Part of a file, so that a large zip is never held in memory. */
  read(key: string, start: number, length: number): Promise<Uint8Array>;
  open(key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null>;
  copy(from: string, to: string): Promise<void>;
  /** At most 1,000 at a time. */
  remove(...keys: string[]): Promise<void>;
}
export class TooLarge extends Error {}

export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown, seconds: number): Promise<void>;
  /** Many at once: those that are there. */
  all<T>(keys: string[]): Promise<Map<string, T>>;
  putAll(rows: [key: string, value: unknown][], seconds: number): Promise<void>;
  /** Adds one, and says how many that makes since the first. One step, so requests sent at the same moment are all counted. */
  add(key: string, seconds: number): Promise<number>;
  /** In how many seconds that begins again. */
  left(key: string): Promise<number>;
}

export interface Mail { send(to: string, subject: string, text: string, headers?: Record<string, string>): Promise<void> }

export interface Config {
  origin: string;                 // https://vsmods.download
  official: string;               // the official Mod DB, asked for mods that are not here
  dev: boolean;                   // shows sent mail in the browser
  test: boolean;  // a test site: says so, and tells search engines to stay away
  /** Who is responsible for the site by law, as its policies state it. Null only on a test site or somebody's own machine. */
  operator: { name: string | null; country: string | null; contact: string | null };
  sample: boolean;                // the catalogue is sample data, and every page says so
  sealKey: CryptoKey;             // AES-GCM: two-factor secrets
  addressKey: CryptoKey;          // HMAC: visitors' addresses, which are never kept as they are
  signKey: { id: string; secret: CryptoKey; public: CryptoKey };  // Ed25519: every release file
  maxFile: number;                // bytes in one mod
  maxImage: number;
  maxAvatar: number;
}

export interface Services {
  config: Config;
  db: Db;
  files: Files;
  cache: Cache;
  /** In this process only: who is over a limit, and until when. Somebody who goes on regardless then costs the database nothing. */
  over?: Pick<Cache, 'get' | 'put'>;
  /** In this process only, and small: what everybody is shown and may be a minute old. See lib/kept.ts. */
  near: Pick<Cache, 'get' | 'put'>;
  mail: Mail;
  fetch: typeof fetch;
  /** The drawings in public/art, by name. Empty where there are none. */
  art: Set<string>;
  /** One download. Written to the database in batches. */
  count(release: number, source: DownloadSource): void;
  /** Copies files from the official Mod DB in the background: the numbers of rows in `imports`. */
  copyLater(imports: number[]): Promise<void>;
  /** A smaller copy of a picture, as WebP. Null: this one cannot be made smaller, or not now. Missing where nothing can do it. */
  shrink?(picture: ReadableStream<Uint8Array>): Promise<Uint8Array | null>;
  /** The folder with the scripts and styles, "/s/1a2b3c4d". Its name changes with what is in it, so that browsers keep them for good. Empty in development. */
  shelf: string;
}
export type DownloadSource = 'web' | 'game' | 'server' | 'pack' | 'api';
