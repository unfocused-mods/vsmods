// What an author has to declare: AI, source, licence and sexual content. The questions, their answers, and the label bits they turn into. The same facts are in
// db/0001_init.sql (ai_questions, label_bits), and test/lists.test.ts checks that the two agree.

export const CODE = [['none', 'No AI'], ['majority_human', 'Majority human'], ['majority_ai', 'Majority AI'], ['entirely_ai', 'Entirely AI']] as const;
export const METHODS = [['none', 'No AI'], ['generated', 'AI-generated'], ['llm_tools', 'LLM with tools']] as const;
export const PROVIDERS = [['anthropic', 'Anthropic'], ['openai', 'OpenAI'], ['google', 'Google'], ['mistral', 'Mistral'], ['xai', 'xAI'], ['other', 'Other']] as const;

/** Every question besides code. Text has no "LLM with tools". */
export const QUESTIONS = [
  { category: 'imagery', place: 'textures', title: 'Textures' }, { category: 'imagery', place: 'ui', title: 'UI' }, { category: 'imagery', place: 'mod_page', title: 'Mod page images' },
  { category: 'topology', place: 'models', title: '3D models' },
  { category: 'text', place: 'in_game', title: 'In-game text' }, { category: 'text', place: 'mod_page', title: 'Mod page text' }, { category: 'text', place: 'translations', title: 'Translations' },
  { category: 'audio', place: 'music', title: 'Music' }, { category: 'audio', place: 'sound_effects', title: 'Sound effects' },
] as const;
export const methodsFor = (category: string) => METHODS.filter(([m]) => category !== 'text' || m !== 'llm_tools');

/** Asked of the mod, its page and its images. */
export const SEXUAL = [['none', 'None'], ['sexual', 'Sexual'], ['kink', 'Kink']] as const;

export const SOURCES = [['public', 'Public'], ['in_package', 'In the download'], ['closed', 'Closed']] as const;
export const ALL_RIGHTS = 'LicenseRef-All-Rights-Reserved';
export const LICENCES: readonly (readonly [string, string])[] = [
  ['MIT', 'MIT'], ['Apache-2.0', 'Apache 2.0'], ['BSD-3-Clause', 'BSD 3-Clause'], ['MPL-2.0', 'MPL 2.0'], ['GPL-3.0-or-later', 'GPL 3.0'], ['LGPL-3.0-or-later', 'LGPL 3.0'], ['AGPL-3.0-or-later', 'AGPL 3.0'],
  ['Unlicense', 'Unlicense'], ['CC0-1.0', 'CC0 1.0'], ['CC-BY-4.0', 'CC BY 4.0'], ['CC-BY-SA-4.0', 'CC BY-SA 4.0'], ['CC-BY-NC-4.0', 'CC BY-NC 4.0'], ['CC-BY-NC-SA-4.0', 'CC BY-NC-SA 4.0'],
  ['CC-BY-ND-4.0', 'CC BY-ND 4.0'], ['CC-BY-NC-ND-4.0', 'CC BY-NC-ND 4.0'], [ALL_RIGHTS, 'All rights reserved'], ['LicenseRef-In-Package', 'Custom, in the download'],
];
export const licenceName = (id: string | null): string => LICENCES.find(([k]) => k === id)?.[1] ?? id ?? 'None';

const bit = (n: number) => 1n << BigInt(n);
export type Group = 'code' | 'images' | 'models' | 'text' | 'audio' | 'source' | 'content' | 'package';
export type Method = 'generated' | 'llm_tools';
/** One choice on the preferences page, and the one bit it stands for. How a thing was made is a choice of its own. */
export interface Label { key: string; group: Group; bit: bigint; place: string; title: string; method?: Method }
const label = (n: number, group: Group, place: string, title: string, method?: Method): Label => ({ key: method ? `${place}-${method}` : place, group, bit: bit(n), place, title, method });
export const CODE_RULES: Label[] = [label(1, 'code', 'code_human', 'Majority human'), label(2, 'code', 'code_ai', 'Majority AI'), label(3, 'code', 'code_full', 'Entirely AI')];
export const PLACE_RULES: Label[] = [
  label(8, 'images', 'textures', 'Textures', 'generated'), label(11, 'images', 'textures', 'Textures', 'llm_tools'),
  label(9, 'images', 'ui', 'UI', 'generated'), label(12, 'images', 'ui', 'UI', 'llm_tools'),
  label(10, 'images', 'page_images', 'Mod page images', 'generated'), label(13, 'images', 'page_images', 'Mod page images', 'llm_tools'),
  label(16, 'models', 'models', '3D models', 'generated'), label(17, 'models', 'models', '3D models', 'llm_tools'),
  label(20, 'text', 'in_game_text', 'In-game text', 'generated'), label(21, 'text', 'page_text', 'Mod page text', 'generated'), label(22, 'text', 'translations', 'Translations', 'generated'),
  label(24, 'audio', 'music', 'Music', 'generated'), label(26, 'audio', 'music', 'Music', 'llm_tools'),
  label(25, 'audio', 'sound_effects', 'Sound effects', 'generated'), label(27, 'audio', 'sound_effects', 'Sound effects', 'llm_tools'),
];
export const CLOSED: Label = label(41, 'source', 'closed', 'Closed source');
export const SEXUAL_RULES: Label[] = [label(44, 'content', 'sexual', 'Sexual'), label(45, 'content', 'kink', 'Kink')];
/** Hidden until somebody chooses otherwise, for people with no account and in the game's own list as well. */
export const SEXUAL_MASK = SEXUAL_RULES.reduce((m, r) => m | r.bit, 0n);
/** Read from the file, not declared. The author says why. */
export const PROGRAMS: Label = label(48, 'package', 'programs', 'Executable files');
export const RULES: Label[] = [...CODE_RULES, ...PLACE_RULES];

/** A disclosure for a program to read. */
export const disclosedAs = (d: { code: string; answers: Map<string, string[]>; providers: string[]; provider_other: string; notes: string; carried_from: string | null; declared_at: Date; changed_at: Date | null; correction: string | null }) => ({
  code: d.code, answers: Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, d.answers.get(`${q.category}:${q.place}`) ?? []])),
  providers: d.providers.map((k) => (k === 'other' && d.provider_other ? d.provider_other : k)), notes: d.notes || null, declared_for: d.carried_from, declared_at: new Date(d.declared_at).toISOString(), changed_at: d.changed_at && new Date(d.changed_at).toISOString(), correction: d.correction,
});

const maskOf = (g: Group) => RULES.filter((r) => r.group === g).reduce((m, r) => m | r.bit, 0n);
export const MASK = { code: maskOf('code'), images: maskOf('images'), models: maskOf('models'), text: maskOf('text'), audio: maskOf('audio') };

/** Something to tick: its value, its words, and the label bit it stands for. "No AI" has none. */
export type Option = readonly [string, string, bigint?];
export const AI_PLACES = ['textures', 'ui', 'page_images', 'models', 'in_game_text', 'page_text', 'translations', 'music', 'sound_effects'] as const;
export type AiPart = 'code' | (typeof AI_PLACES)[number];
export const AI_PARTS: readonly AiPart[] = ['code', ...AI_PLACES];
/** The parts of a mod and what can be ticked for each. The preferences page has the same rows. */
export const AI_TICKS = Object.fromEntries(AI_PARTS.map((k) => {
  const rules = k === 'code' ? CODE_RULES : PLACE_RULES.filter((r) => r.place === k);
  return [k, { title: k === 'code' ? 'Code' : rules[0]!.title, options: [['none', 'No AI'], ...(k === 'code' ? CODE.slice(1).map(([v, t], i) => [v, t, rules[i]!.bit]) : rules.map((r) => [r.method, METHODS.find(([m]) => m === r.method)![1], r.bit]))] }];
})) as unknown as Record<AiPart, { title: string; options: readonly Option[] }>;

/** Parts that have one word between them, for when all of them were ticked. UI, textures and mod page images have none: each is named. */
const ALL_OF: readonly (readonly [Group, string])[] = [['text', 'text'], ['audio', 'audio']];
/** As in a sentence: "textures", "UI", "3D models". */
const small = (title: string) => (/^[A-Z][a-z]/.test(title) ? title[0]!.toLowerCase() + title.slice(1) : title);
/** What was made with AI and how, in short lines: "Code: Majority AI", "AI-generated: UI, text", "LLM with tools: 3D models". */
export function usesOf(labels: bigint): string[] {
  const code = CODE_RULES.find((r) => labels & r.bit);
  const by = (m: string) => { const on = PLACE_RULES.filter((r) => r.method === m && labels & r.bit); return [...new Set(on.map((r) => { const all = ALL_OF.find(([g]) => g === r.group); return all && PLACE_RULES.every((x) => x.group !== r.group || x.method !== m || labels & x.bit) ? all[1] : small(r.title); }))]; };
  return [...(code ? [`Code: ${code.title}`] : []), ...METHODS.slice(1).flatMap(([m, t]) => { const l = by(m); return l.length ? [`${t}: ${l.join(', ')}`] : []; })];
}
/** Always shown, whatever the reader's preferences. */
export const contentOf = (labels: bigint): string[] => SEXUAL_RULES.filter((r) => labels & r.bit).map((r) => (r.place === 'sexual' ? 'Sexual content' : r.title));
/** The labels a person asked to be warned about. */
export const warningsFor = (labels: bigint, warn: bigint): string[] => [...usesOf(labels & warn), ...(labels & warn & CLOSED.bit ? ['Closed source'] : [])];
