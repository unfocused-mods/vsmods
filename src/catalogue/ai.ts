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
export type Group = 'code' | 'images' | 'models' | 'text' | 'audio' | 'source' | 'content';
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
export const RULES: Label[] = [...CODE_RULES, ...PLACE_RULES];

/** A disclosure for a program to read. */
export const disclosedAs = (d: { code: string; answers: Map<string, string[]>; providers: string[]; provider_other: string; notes: string; declared_at: Date; correction: string | null }) => ({
  code: d.code, answers: Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, d.answers.get(`${q.category}:${q.place}`) ?? []])),
  providers: d.providers.map((k) => (k === 'other' && d.provider_other ? d.provider_other : k)), notes: d.notes || null, declared_at: new Date(d.declared_at).toISOString(), correction: d.correction,
});

const maskOf = (g: Group) => RULES.filter((r) => r.group === g).reduce((m, r) => m | r.bit, 0n);
export const MASK = { code: maskOf('code'), images: maskOf('images'), models: maskOf('models'), text: maskOf('text'), audio: maskOf('audio') };
export const AI_MASK = Object.values(MASK).reduce((a, b) => a | b, 0n);

type Test = { all?: bigint; any?: bigint; none?: bigint };
/** The AI filters, each as a test on the label bits. */
export const FILTERS: Record<'code' | 'images' | 'models' | 'text' | 'audio', { title: string; options: [string, string, Test][] }> = {
  code: { title: 'Code', options: [['none', 'No AI', { none: MASK.code }], ['majority_human', 'Majority human', { any: bit(1) }], ['majority_ai', 'Majority AI', { any: bit(2) }], ['entirely_ai', 'Entirely AI', { any: bit(3) }]] },
  images: { title: 'Images', options: [['none', 'No AI', { none: MASK.images }], ['generated', 'AI-generated', { any: bit(8) | bit(9) | bit(10) }], ['llm_tools', 'LLM with tools', { any: bit(11) | bit(12) | bit(13) }]] },
  models: { title: '3D models', options: [['none', 'No AI', { none: MASK.models }], ['generated', 'AI-generated', { any: bit(16) }], ['llm_tools', 'LLM with tools', { any: bit(17) }]] },
  text: { title: 'Text', options: [['none', 'No AI', { none: MASK.text }], ['generated', 'AI-generated', { any: MASK.text }], ['translations', 'Translations only', { any: bit(22), none: bit(20) | bit(21) }]] },
  audio: { title: 'Audio', options: [['none', 'No AI', { none: MASK.audio }], ['generated', 'AI-generated', { any: bit(24) | bit(25) }], ['llm_tools', 'LLM with tools', { any: bit(26) | bit(27) }]] },
};
export const SEXUAL_FILTER: [string, string, Test][] = [['none', 'None', { none: SEXUAL_MASK }], ['any', 'Sexual or kink', { any: SEXUAL_MASK }], ['sexual', 'Sexual', { any: bit(44) }], ['kink', 'Kink', { any: bit(45) }]];
export type AiPart = keyof typeof FILTERS;
export const AI_PARTS = Object.keys(FILTERS) as AiPart[];

const small = (k: AiPart) => (k === 'models' ? '3D models' : k);
/** What was made with AI and how, in short lines: "Code: Majority AI", "AI-generated: images, text", "LLM with tools: 3D models". */
export function usesOf(labels: bigint): string[] {
  const code = CODE_RULES.find((r) => labels & r.bit), by = (m: Method) => AI_PARTS.filter((k) => PLACE_RULES.some((r) => r.group === k && r.method === m && labels & r.bit)).map(small);
  return [...(code ? [`Code: ${code.title}`] : []), ...METHODS.slice(1).flatMap(([m, t]) => { const l = by(m as Method); return l.length ? [`${t}: ${l.join(', ')}`] : []; })];
}
/** Always shown, whatever the reader's preferences. */
export const contentOf = (labels: bigint): string[] => SEXUAL_RULES.filter((r) => labels & r.bit).map((r) => (r.place === 'sexual' ? 'Sexual content' : r.title));
/** The labels a person asked to be warned about. */
export const warningsFor = (labels: bigint, warn: bigint): string[] => [...usesOf(labels & warn), ...(labels & warn & CLOSED.bit ? ['Closed source'] : [])];
