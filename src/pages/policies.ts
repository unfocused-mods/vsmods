// The site's policies, and what was made with AI. What they say about data has to be what the code does: the time limits come from src/policy.ts, which the code keeps to.
import { Hono } from 'hono';
import { CODE, METHODS, PROVIDERS, QUESTIONS } from '../catalogue/ai.ts';
import { title } from '../catalogue/query.ts';
import { cookieName, type App, type Ctx } from '../http.ts';
import { ELSEWHERE, IN_FORCE, KEEP, MIN_AGE } from '../policy.ts';
import { page } from './layout.ts';
import { attr, day, facts, html, link, many, type Html, type Part } from './parts.ts';

export const policies = new Hono<App>();
export const POLICIES = [['privacy', 'Privacy'], ['terms', 'Terms of use'], ['content', 'Content rules'], ['copyright', 'Copyright'], ['cookies', 'Cookies'], ['monetisation', 'Monetisation'], ['ai', 'AI usage']] as const;
type Id = (typeof POLICIES)[number][0];
export const SOURCE = 'https://github.com/unfocused-mods/vsmods';

// ---- the parts of a policy
interface Section { id: string; t: string; html: Html }
const part = (id: string, t: string, inner: Part, note: Part = ''): Section => ({ id, t, html: html`<section class="sect" id="${id}"><div><h2>${t}</h2>${note && html`<p>${note}</p>`}</div><div>${inner}</div></section>` });
const list = (l: Part[]): Html => html`<ul>${l.map((x) => x && html`<li>${x}</li>`)}</ul>`;
/** On a narrow page each row becomes a block, and each cell says which column it is from. */
export const table = (heads: string[], rows: Part[][]): Html => html`<table class="stack"><thead><tr>${heads.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((x, i) => (i ? html`<td data-th="${heads[i]!}">${x}</td>` : html`<th scope="row">${x}</th>`))}</tr>`)}</tbody></table>`;
const out = (url: string, t: string): Html => html`<a href="${url}" rel="noopener">${t}</a>`;
const email = (c: Ctx, none = 'the contact address (not set)'): Part => { const to = c.get('s').config.operator.contact; return to ? html`<a href="mailto:${to}">${to}</a>` : none; };
const days = (n: number): string => many(n, 'day');
const operator = (c: Ctx): (readonly [string, Part])[] => { const o = c.get('s').config.operator; return [['Operator', o.name ?? 'Not set'], ['Country', o.country ?? 'Not set'], ['Contact', email(c, 'Not set')]]; };

/** Until the operator is named nobody stands behind these pages, so they say so. */
const draft = (c: Ctx): boolean => { const o = c.get('s').config.operator; return !(o.name && o.country && o.contact); };
const banner = (c: Ctx): Part => draft(c) && html`<p class="draft">Draft for the test site. Not in force.</p>`;
const since = (c: Ctx, id: Id): string => (draft(c) ? 'Not set' : day(IN_FORCE[id]));

const nav = (path: string): Html => html`<nav class="nav" aria-label="Policies"><div>${([['', 'Policies'], ...POLICIES] as const).map(([k, t]) => { const u = `/policies${k && `/${k}`}`; return html`<a href="${u}" ${attr('aria-current="page"', u === path)}><span>${t}</span></a>`; })}</div><h4>Browse</h4><div><a href="/"><span>Home</span></a><a href="/mods"><span>All mods</span></a><a href="/api"><span>API</span></a></div></nav>`;
const policy = (c: Ctx, id: Id, about: (readonly [string, Part])[], parts: Section[]): Promise<Response> => page(c, { title: title(POLICIES, id), cls: 'policy', side: nav(`/policies/${id}`), main: html`${banner(c)}<p class="crumb">${link('/policies', 'Policies')}</p><h1>${title(POLICIES, id)}</h1>${part('about', 'About', facts([['In force from', since(c, id)], ...about, ['Contents', html`<span class="index">${parts.map((p) => link(`#${p.id}`, p.t))}</span>`]])).html}${parts.map((p) => p.html)}` });
const changes = part('changes', 'Changes', html`<p>A new version is published on this page 30 days before it takes effect, or sooner where the law or a security problem requires it.</p><p>Earlier versions: ${out(`${SOURCE}/commits/main/src/pages/policies.ts`, 'text')}, ${out(`${SOURCE}/commits/main/src/policy.ts`, 'time limits, age and dates')}.</p>`);

policies.get('/policies', (c) => page(c, { title: 'Policies', cls: 'policy', side: nav('/policies'), main: html`${banner(c)}<h1>Policies</h1>
<div class="wide">${table(['Policy', 'In force from'], POLICIES.map(([k, t]) => [link(`/policies/${k}`, t), since(c, k)]))}</div>
${[part('contact', 'Contact', facts([...operator(c), ['Language', 'English']]), 'Users, rights holders and authorities.'),
part('security', 'Vulnerabilities', html`<p>${out(`${SOURCE}/security/policy`, 'Report privately on GitHub')}</p>`)].map((p) => p.html)}` }));

// ---- privacy
/** What stays after an account is deleted, and for whom. The page that deletes it shows the rows that apply. */
export const KEPT: [who: '' | 'choice' | 'passes' | 'held' | 'mods', data: string, reason: string, long: string][] = [
  ['choice', 'Mods you leave up', 'Other people use them.', 'No limit. The author is shown as “Deleted user”.'],
  ['passes', 'Mods with another maintainer', 'They are that person’s work too.', 'They pass to that maintainer.'],
  ['held', 'Locked mods, and mods with a blocked version', 'Players who have them are warned.', 'No limit. The author is shown as “Deleted user”.'],
  ['mods', 'Mod IDs', 'Only whoever has them on the Mod DB can use them here.', 'No limit.'],
  ['', 'Account number, dates of creation and deletion', 'Versions, reports and log entries refer to them.', 'No limit.'],
  ['', 'Log entries about mods and comments', 'Investigating misuse.', `${days(KEEP.log)} from the entry.`],
  ['', 'Reports you sent', 'Handling them.', `${days(KEEP.closedReport)} from the decision.`],
  ['', 'Database backups', 'Recovery after a failure.', `${days(ELSEWHERE.backup)}.`],
];
const CONTRACT = 'Contract', INTEREST = 'Legitimate interests';

policies.get('/policies/privacy', (c) => {
  const nz = c.get('s').config.operator.country === 'New Zealand';
  return policy(c, 'privacy', [...operator(c), ['Law', html`GDPR, UK GDPR${nz && ', Privacy Act 2020 (New Zealand)'}`]], [
part('data', 'Data', html`<h3>Without an account</h3>${table(['Data', 'Purpose', 'Legal basis', 'Kept'], [
    ['IP address, browser, address requested', 'Sending the page, security', INTEREST, 'Not stored by vsmods. Cloudflare handles them to deliver the page'],
    ['Error messages of the site', 'Finding faults', INTEREST, `${days(ELSEWHERE.errorLog)}, in Cloudflare’s log`],
    ['Comments on the official Mod DB about a mod that is listed here: text, date, username and profile address there', 'Showing with a mod what was written about it', INTEREST, `Until removed there or here. The text is erased ${days(KEEP.removedComment)} later, or ${days(KEEP.moderatedComment)} if a moderator removed it. The writer can object at any time`],
    ['Hash of the IP address, made with a secret key and different each day. For IPv6, a hash of the network (/64) instead of the address', 'Rate limits, counting once who follows a download link', INTEREST, 'Up to 2 hours'],
    ['Your answer to a poll and its time, with a hash of the IP address, made with a secret key and different in each poll. For IPv6, a hash of the network (/64) instead of the address', 'Counting one vote for each address or network', INTEREST, 'The hash until the poll is closed, then removed within an hour. The answer and its time, without the hash, for as long as the result is shown'],
    ['Preferences', 'Showing the site as chosen', INTEREST, html`In your browser only: ${link('/policies/cookies', 'Cookies')}`]])}
<h3>With an account</h3>${table(['Data', 'Purpose', 'Legal basis', 'Kept'], [
    ['Email address', 'Signing in, notices about your account and content', CONTRACT, 'Until the account is deleted'],
    ['Username, name, avatar (drawing or uploaded picture), About, website', 'Public profile', CONTRACT, 'Until changed or the account is deleted'],
    ['Earlier usernames', 'Keeping others from taking them, and redirecting to your page unless you turn that off', INTEREST, 'Until the account is deleted'],
    ['Sign-in links: email address, hash of the link', 'Signing in', CONTRACT, `${KEEP.linkMinutes} minutes, then removed within an hour`],
    ['Sessions: browser and system, time of sign-in, hash of the token', 'Staying signed in', CONTRACT, `${days(KEEP.session)}, or until you sign out`],
    ['Time of the last sign-in', 'Deleting unused accounts', INTEREST, 'Until the account is deleted'],
    ['Public keys of passkeys, encrypted authenticator key, hashes of recovery codes', 'Signing in, confirming changes', CONTRACT, 'Until removed or the account is deleted'],
    ['Preferences, hidden authors, commenters and tags, followed mods, saved searches', 'Showing the site as chosen', CONTRACT, 'Until changed or the account is deleted'],
    ['Notifications: which new versions, and when they were read', 'Telling you about them', CONTRACT, `${days(KEEP.notification)} after the last change`],
    ['Notification settings, time of the last email about them', 'Telling you about them on the site, and by email if you turn that on', CONTRACT, 'Until changed or the account is deleted'],
    ['Mods, versions, images, declarations, who made them, and the name of the mod’s owner on the Mod DB', 'Listing your mods', CONTRACT, 'Until the account is deleted, or removal is asked for'],
    ['Team of a mod: members, roles, invitations', 'Working on a mod with others', CONTRACT, `Until the member leaves or the account is deleted. Unanswered or declined: ${days(KEEP.invitation)}`],
    ['Copies of your mods’ files, while they are checked', 'Checksum, dependencies, executable files', CONTRACT, `Until the check has ended, ${days(KEEP.upload)} at most`],
    ['Mod DB account: username and profile, if you link one', 'Proving that it is yours, importing your mods and keeping them up to date', CONTRACT, 'Until unlinked or the account is deleted'],
    ['What was read on the Mod DB for your mods, and what went wrong', 'Importing', CONTRACT, days(KEEP.importList)],
    ['Checksums of the usernames on the official Mod DB', 'Keeping each username for the person who has it there', INTEREST, 'For as long as vsmods runs'],
    ['Tokens you make: name, what they allow, hash of the token, time of the last use', 'Letting your own programs use your account', CONTRACT, `Until deleted, or ${days(30)} after they expire`],
    ['Apps you connect: name, address, what you allowed, hashes of their tokens, time of the last use', 'Letting an app or an assistant use your account', CONTRACT, `Until disconnected, or ${days(KEEP.app)} without use`],
    ['Log: imports, declarations, edits, teams and ownership, security changes, moderation', 'Investigating misuse', INTEREST, days(KEEP.log)],
    ['Reports, notices and other email to the contact address', 'Handling them', INTEREST, `${days(KEEP.closedReport)} after the matter is closed`]])}
<p>Legal basis: GDPR Article 6(1)(b) for contract, Article 6(1)(f) for legitimate interests. Nothing rests on consent.</p><p>Legitimate interests: keeping the site available and secure, counting downloads, asking what people want from vsmods and counting each vote once, tracing misuse of accounts and files, answering complaints.</p>
<p>An account needs an email address and a username. Everything else is optional. Browsing and downloading need no account.</p><p>No automated decisions about people. No profiling, analytics or advertising. Data about you is never sold: ${link('/policies/monetisation', 'Monetisation')}.</p>`),
part('public', 'Public data', html`<p>Username, name, avatar, About, website, mods, and the teams of mods you are on. Comments are public on the official Mod DB and here. Each shows the username it has there, and links to the original and to the writer’s profile. If the writer has linked that Mod DB account, it also links to their page here. Mods, with their authors and teams, are also in the ${link('/api', 'API and MCP server')}. So are comments, and the page of a user. Email addresses are not public.</p><p>An app that you connect gets what you allow it, under ${link('/account/access', 'Tokens and apps')}. What it does with that is between you and whoever runs it.</p><p>Download counts come from the Mod DB. How many followed a download link here is counted for each version. Who downloaded is not recorded, apart from the hash that changes each day and is kept for up to 2 hours.</p>`),
part('recipients', 'Recipients', html`${table(['Recipient', 'Data', 'Place'], [
    [out('https://www.cloudflare.com/cloudflare-customer-dpa/', 'Cloudflare, Inc.'), 'Hosting, file storage, email delivery, request log: everything sent to and from the site, images, email addresses of those who are sent an email', 'Worldwide, company in the USA'],
    [out('https://planetscale.com/legal/data-processing-addendum', 'PlanetScale, Inc.'), 'Database, on Amazon Web Services: everything in the tables above except request logs and files', 'Dublin, Ireland, company in the USA'],
    [out('https://mods.vintagestory.at', 'Official Mod DB'), 'From whoever downloads a mod: IP address, and the browser or game. Every mod file is there. Looking at vsmods sends it nothing, except for images in descriptions that are there. From the vsmods server: usernames chosen for an account, the username of a Mod DB account you link, the numbers of its mods, and mod IDs that a game asks for and vsmods does not have', 'Set by its operator']])}
<p>Cloudflare and PlanetScale process the data for vsmods under a data processing agreement. Both agreements contain the EU standard contractual clauses and the UK addendum for transfers to the USA. Both companies state that they take part in the EU–US Data Privacy Framework and its UK extension.</p>${nz && html`<p>The operator reads the data from New Zealand, which has an EU ${out('https://eur-lex.europa.eu/eli/dec_impl/2013/65/oj', 'adequacy decision')}.</p>`}<p>Authorities get data where the law requires it. Data is not sold.</p>`),
part('embeds', 'Content from other sites', html`${table(['Content', 'Requested', 'The other site gets'], [
    ['Images in descriptions', 'When they come into view', 'IP address, browser'],
    ['Background images in the Original layout', 'When the description is shown', 'IP address, browser, the address of vsmods'],
    ['Video files', 'When played', 'IP address, browser, the address of vsmods'],
    ['YouTube videos, from youtube-nocookie.com', 'When Play is pressed', 'IP address, browser, the address of vsmods. YouTube can then store data in the browser']])}
<p>Authors choose these images and videos. With JavaScript off, descriptions are plain text and nothing is requested. Images in a mod’s gallery and thumbnails come from vsmods, and so does the picture shown for a YouTube video before Play is pressed.</p>`),
part('rights', 'Your rights', html`${table(['Right', 'How'], [
    ['Access, copy to take elsewhere', html`${link('/account/data', 'Your data')}, Download: everything held about the account, as JSON`],
    ['Correction', html`${link('/account', 'Profile')}. The username and the email address have pages of their own: ${link('/account/username', 'Username')}, ${link('/account/email', 'Email')}`],
    ['Deletion', html`${link('/account/data', 'Your data')}, Delete account`],
    ['Removal of your comments', html`Delete them on the Mod DB, and they are removed here too. Or write to ${email(c)}: they are removed here only, and not copied again`],
    ['Restriction, and anything without an account', html`Write to ${email(c)}`]])}
<p>Requests are free. They are answered within 20 working days, and never later than one month. Proof that the account is yours may be asked for.</p>`),
part('object', 'Right to object', html`<p><b>You can object at any time to processing that rests on legitimate interests.</b> Write to ${email(c)} and give the reasons that come from your situation. The processing stops unless there are compelling grounds to go on.</p>`),
part('complaints', 'Complaints', html`<p>Write to ${email(c)}. Receipt is confirmed within 30 days.</p><p>You can also complain to an authority:</p>${list([
    nz && html`New Zealand: ${out('https://www.privacy.org.nz/your-rights/making-a-complaint-to-the-privacy-commissioner/', 'Office of the Privacy Commissioner')}`, html`EU and EEA: ${out('https://www.edpb.europa.eu/about-edpb/our-members_en', 'the data protection authority of your country')}`, html`United Kingdom: ${out('https://ico.org.uk/make-a-complaint/', 'Information Commissioner')}`])}`),
part('unused', 'Unused accounts', html`<p>An account that nobody has signed in to for ${KEEP.idle / 365} years is deleted. An email says so ${days(KEEP.idleNotice)} before. Accounts with published mods stay.</p>`),
part('deleted', 'Deleted accounts', html`<p>Deleted at once: email address, usernames, name, avatar and its picture, About, website, sign-in data, preferences, followed mods, notifications, saved searches, places on teams, unfinished imports, comments of the Mod DB account you linked, and your mods if you choose so. Images leave storage within a day. Nothing changes on the Mod DB.</p><p>Kept:</p>${table(['Data', 'Reason', 'How long'], KEPT.map(([, ...r]) => r))}<p>Copies that other people have downloaded are not affected.</p>`),
part('age', 'Age', html`<p>Accounts are for people aged ${MIN_AGE} or older.</p>`),
changes]);
});

// ---- terms
policies.get('/policies/terms', (c) => {
  const o = c.get('s').config.operator;
  return policy(c, 'terms', operator(c), [
part('accounts', 'Accounts', list([`You are ${MIN_AGE} or older.`, 'You keep your sign-in to yourself. You are responsible for what is done with your account.', html`You can delete the account at any time: ${link('/account/data', 'Your data')}.`])),
part('mods', 'Mods you list', html`${list(['They stay yours, and their files stay on the official Mod DB.', 'You list only mods that you own there.', 'You allow vsmods to show their pages, images, versions and comments as they are there, to check their files, and to send players to the files there. Worldwide, free of charge, for as long as a mod is on vsmods.', 'You can take a mod off vsmods at any time.', 'What others may do with a mod is set by the licence you declare.', 'AI usage, source, licence and sexual content are declared truthfully. Moderators can correct a false declaration.', 'A new version is listed with the answers of the one before it, and says so, until you confirm or change them.', 'The owner of a mod answers for it, and for what its maintainers declare. If a mod gets another owner on the Mod DB, it is hidden here until that person imports it.', html`They keep to the ${link('/policies/content', 'Content rules')} and the ${link('/policies/copyright', 'Copyright rules')}.`])}`),
part('use', 'Not allowed', list(['Attacking the site, or getting around its limits or security.', html`More requests than the ${link('/api', 'API')} allows.`, 'Collecting personal data about users.', 'Raising download, follower or comment counts artificially.', 'Pretending to be another person or project.', 'A new account to get around a closed one.'])),
part('moderation', 'Moderation', html`${list(['Decisions are made by the operator and by moderators whom the operator names. Not by software.', 'They can remove comments, correct declarations, lock or remove mods, block versions and close accounts. Players who have a blocked version are warned in the game. Nothing of this changes the Mod DB.', 'Files are checked by software: one that is not a valid mod is not listed, and its author is told why. A mod with executable files is labelled, and its author has to say why it needs them.', `Moderators’ actions are logged. The log is kept for ${days(KEEP.log)}.`])}`),
part('decisions', 'Reasons and objections', html`<p>If vsmods removes or restricts what you posted, or closes your account, you are told by email what, why, and which rule or law it rests on.</p><p>To object, write to ${email(c)} within 6 months. A person decides, and the answer gives the reasons. You can also go to court.</p>`),
part('service', 'The service', html`${list(['Free. It can change, be interrupted or end.', 'Mods are made by other people. The check of a file does not prove that a mod is safe, works or is legal.', 'As far as the law allows, vsmods is provided without warranty, and the operator is not liable for damage from mods or from interruptions. Rights that the law gives you as a consumer stay.', 'Not affiliated with Anego Studios. Vintage Story belongs to Anego Studios.'])}`),
part('law', 'Law', html`<p>${o.country ? `The law of ${o.country}. ` : 'Not set. '}Protection that the law of the country you live in gives you as a consumer stays.</p>`),
changes]);
});

// ---- content rules
policies.get('/policies/content', (c) => policy(c, 'content', [['Applies to', 'Mods, mod pages, images, comments, profiles'], ['Contact', email(c, 'Not set')]], [
part('sexual', 'Sexual content', html`${table(['Content', 'Rule'], [['Nudity, sexual themes, kink items', 'Allowed if declared'], ['Pornography: explicit depictions of sex', 'Not allowed'], ['Sexual content about minors, real or drawn', 'Not allowed']])}<p>Declared content is hidden until somebody turns it on in ${link('/account/preferences', 'Preferences')}.</p>`),
part('banned', 'Not allowed', list(['Malware, and code that harms, spies on or takes over a computer, account or server.', 'Code that sends data about players elsewhere without saying so on the mod page.', html`Other people’s work without permission: ${link('/policies/copyright', 'Copyright')}.`, 'False declarations of AI usage, source, licence, sexual content or executable files.', 'Threats, harassment, and hatred of people for who they are.', 'Other people’s personal data without their agreement.', 'Spam and advertising. A donation link is allowed.', 'Anything else that is illegal.'])),
part('report', 'Report content', html`<p>Press Report on the mod, the comment or the user’s page. Without an account, write to ${email(c)}:</p>${list(['The address of the page, and which part of it.', 'What is wrong, and which rule or law it breaks.', 'Your name and email address. Not needed for sexual content about minors.', 'That what you say is correct and complete as far as you know.'])}<p>Receipt is confirmed by email. A person decides, and you are told the decision, the reasons and how to object. The author is told the reasons, and who reported only where that cannot be avoided.</p><p>${out(`${SOURCE}/security/policy`, 'Vulnerabilities')} are reported on GitHub.</p>`),
part('consequences', 'Consequences', html`<p>Removed or hidden content, a locked mod, a blocked version or a closed account, depending on how serious it is and whether it is repeated. ${link('/policies/terms#decisions', 'Reasons and objections')}</p>`),
changes]));

// ---- copyright
policies.get('/policies/copyright', (c) => policy(c, 'copyright', operator(c), [
part('rule', 'Rule', html`<p>List only what you made, or have permission or a licence to publish. The licence field says what others may do with it.</p>`),
part('report', 'Report infringement', html`<p>The owner of the copyright, or somebody authorised to act for them, presses Report on the mod and chooses Copyright, or writes to ${email(c)}. Include:</p>${list(['The work, and where it can be seen.', 'The address of each mod or image on vsmods that copies it.', 'The owner’s name, postal address, email address and telephone number. The same for whoever acts for them.', 'What makes the copy an infringement.', 'That you believe in good faith that the use is not permitted, and that the notice is correct.', 'Your signature. A typed name is enough.'])}`),
part('after', 'After a report', list(['Receipt is confirmed.', 'If the report is justified, the mod or image is removed from vsmods or closed to the public without delay. Copies of an image near readers last up to an hour.', 'Mod files are on the official Mod DB, and can only be removed there.', 'Its author is told by email what was removed and why.', 'You are told the decision and the reasons.'])),
part('objection', 'Object to a removal', html`<p>Write to ${email(c)}:</p>${list(['What was removed, and its address.', 'Why you may publish it: your own work, permission, a licence, or an exception in the law.', 'Proof, where there is any.', 'Your name and email address.'])}<p>The person who reported it is told. If the objection is justified, the content is restored. A court can decide what vsmods cannot.</p>`),
part('repeat', 'Repeated infringement', html`<p>The account is closed.</p>`),
part('site', 'The site itself', html`<p>The code is under the ${out(`${SOURCE}/blob/main/LICENSE`, 'MIT licence')}. The typefaces are under the Open Font License: ${link('/fonts/OFL.txt', 'Archivo')} and ${link('/fonts/OFL-title.txt', 'Jersey 10')}, in which three letters are changed. Mods belong to their authors. Vintage Story, and the models the category and account drawings show, belong to Anego Studios.</p>`),
changes]));

// ---- cookies
policies.get('/policies/cookies', (c) => policy(c, 'cookies', [['Contact', email(c, 'Not set')]], [
part('cookies', 'Cookies', table(['Name', 'Purpose', 'Set when', 'Kept'], [
    [html`<code>${cookieName(c.get('s'))}</code>`, 'Keeps you signed in', 'You sign in', `${days(KEEP.session)}, or until you sign out`],
    [html`<code>prefs</code>`, 'Preferences, theme, game version, list or grid, hidden authors, commenters and tags', 'You change one of these without an account', `${days(KEEP.guestCookie)}, or until you sign in`],
    [html`<code>shown</code>`, 'Mods with sexual content that you chose to open', 'You press “Show mod”', 'Until the browser is closed'],
    [html`<code>setup</code>`, 'Keeps “Configure Vintage Story to use vsmods as its mod DB” hidden on the main page', 'You press Hide there', days(KEEP.guestCookie)],
    [html`<code>poll</code>`, 'Keeps a poll hidden on the main page', 'You vote, or press Hide there', days(KEEP.guestCookie)],
    [html`<code>changed</code>`, 'Keeps the browser from showing a page from before a change', 'You change or post something', '12 seconds']])),
part('storage', 'Other browser storage', table(['Name', 'Purpose', 'Set when', 'Kept'], [
    ['Network Error Logging, by Cloudflare', 'The browser reports failed connections to vsmods to Cloudflare', 'Any page is loaded', '7 days']])),
part('none', 'Not used', html`<p>Advertising, analytics and tracking cookies. Cookies of other companies, until you play a ${link('/policies/privacy#embeds', 'YouTube video')}.</p>`),
part('delete', 'Delete them', html`<p>In the browser’s settings. The site works without them, but nobody can sign in and nothing is remembered.</p>`),
changes]));

// ---- AI usage: the questions every author answers, answered for the site
const OURS: Record<string, [method: string, about: string]> = {
  'imagery:textures': ['none', 'There are none'], 'imagery:ui': ['llm_tools', 'Page design, logo, icons, and the letters t, r and f of the title typeface'], 'imagery:mod_page': ['llm_tools', 'Category and account drawings: renders of the game’s own 3D models, made by a script'],
  'topology:models': ['none', 'There are none'], 'text:in_game': ['generated', 'Interface text, emails'], 'text:mod_page': ['generated', 'Policies, API reference'], 'text:translations': ['none', 'There are none'],
  'audio:music': ['none', 'There is none'], 'audio:sound_effects': ['none', 'There are none'],
};
const answer = (t: string): Part => (t === METHODS[0][1] ? t : html`<b>${t}</b>`);
policies.get('/policies/monetisation', (c) => policy(c, 'monetisation', operator(c), [
part('ads', 'Ads', html`<p>vsmods will never publish ads.</p><p>A YouTube video on a mod page is played by YouTube, which can show its own.</p>`),
part('data', 'User data', html`<p>User data will never be sold. Who receives data to run the site: ${link('/policies/privacy', 'Privacy')}.</p>`),
part('costs', 'Operating costs', html`<p>May be recovered through paid memberships on Patreon.</p>`),
part('end', 'If the site cannot be sustained', html`<p>It will be shut down.</p>`),
changes]));

policies.get('/policies/ai', (c) => policy(c, 'ai', [['AI provider', title(PROVIDERS, 'anthropic')], ['Model', 'Claude'], ['Directed and reviewed by', 'A person']], [
part('declaration', 'Declaration', html`${table(['Part of vsmods', 'AI usage', 'Covers'], [['Code', answer(title(CODE, 'entirely_ai')), html`All of it: ${out(SOURCE, 'source')}`], ...QUESTIONS.map((q) => { const [m, about] = OURS[`${q.category}:${q.place}`]!; return [q.title, answer(title(METHODS, m)), about]; })])}`, 'The questions every mod author answers.'),
part('not', 'Made without AI', html`<p>The typefaces, ${link('/fonts/OFL.txt', 'Archivo')} and ${link('/fonts/OFL-title.txt', 'Jersey 10')}, except the letters t, r and f of the second. The 3D models in the drawings, which are the game’s.</p>`),
part('running', 'On the running site', list(['No data is sent to an AI.', 'Moderation, search and the order of lists use no AI.', html`The ${link('/api#mcp', 'MCP server')} lets people’s own AI assistants read public listings and comments. An assistant that somebody connects to their account can also do there what they allow: ${link('/api#access', 'Access')}.`])),
part('mods', 'Mods', html`<p>Each mod has its own declaration, under “AI usage” on its page. ${link('/account/preferences', 'Preferences')} hides or marks mods by it.</p>`)]));
