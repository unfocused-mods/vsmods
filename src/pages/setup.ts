// How to make the game ask vsmods for its mods: what to type, or which line of which file to change.
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { App, Ctx } from '../http.ts';
import { page } from './layout.ts';
import { html, outLink, section, titled, type Html } from './parts.ts';

export const setup = new Hono<App>();
const HIDDEN = 'setup', cmd = (text: string): Html => html`<p class="cmd copyable"><code>${text}</code><button type="button" class="btn" data-copy="${text}">Copy</button></p>`, steps = (l: Html[]): Html => html`<ol class="steps">${l.map((x) => html`<li>${x}</li>`)}</ol>`;

/** On the front page, until somebody hides it. */
export const setupBanner = (c: Ctx): Html | false => getCookie(c, HIDDEN) !== 'hidden' && html`<form class="notice" method="post" action="/setup/hide"><p><b>Configure Vintage Story to use vsmods as its mod DB</b> <span>1-click install, joining servers, /moddb</span></p><a class="btn go" href="/setup">Set up</a><button class="link">Hide</button></form>`;
setup.post('/setup/hide', (c) => { setCookie(c, HIDDEN, 'hidden', { path: '/', httpOnly: true, sameSite: 'Lax', secure: c.get('s').config.origin.startsWith('https:'), maxAge: 400 * 86400 }); return c.redirect('/', 303); });

setup.get('/setup', (c) => {
  const { origin, official } = c.get('s').config, here = `${origin}/`, there = `${official}/`;
  return page(c, { title: 'Set up the game', about: { text: 'Make Vintage Story install its mods from vsmods.', path: '/setup', image: { url: '/icon.png', width: 192, height: 192 } }, main: html`${titled('Set up the game')}
<p class="intro">For Vintage Story 1.21 and later. 1-click install, joining a server and <code>/moddb</code> then get their mods from vsmods. Mods that are only on the official Mod DB still work.</p>
${section('In the game', html`${steps([html`Open a world.`, html`Press T, paste this and press Enter:${cmd(`.clientconfig modDbUrl ${here}`)}`, html`The chat answers: <code>modDbUrl now set to ${here}</code>`])}`, 'No restart needed.')}
${section('In the settings file', html`${steps([html`In the main menu, select Mod Manager, then Open Mods Folder. The settings file is one folder up: <code>clientsettings.json</code>`, html`Quit the game. It overwrites the file while it runs.`, html`Open the file in a text editor. Find the line with <code>modDbUrl</code> and change it to:${cmd(`"modDbUrl": "${here}",`)}`, html`Save, and start the game.`])}
<dl class="facts"><div><dt>Windows</dt><dd><code>%APPDATA%\\VintagestoryData</code></dd></div><div><dt>Linux</dt><dd><code>~/.config/VintagestoryData</code></dd></div><div><dt>macOS</dt><dd><code>~/Library/Application Support/VintagestoryData</code></dd></div></dl>`, 'Without opening a world.')}
${section('On a server', html`${steps([html`Stop the server.`, html`In its data folder, open <code>serverconfig.json</code>. Find the line with <code>ModDbUrl</code> and change it to:${cmd(`"ModDbUrl": "${here}",`)}`, html`Start the server.`])}`, 'For the command /moddb. Players who join get the mods from the address set in their own game.')}
${section('Check', html`<p>This shows the address in use:</p>${cmd('.clientconfig modDbUrl')}<p>Then select 1-click install on any mod. If a world is open, the game leaves it first.</p>`)}
${section('Undo', html`${cmd(`.clientconfig modDbUrl ${there}`)}`, html`Back to the ${outLink(there, 'official Mod DB')}.`)}` });
});
