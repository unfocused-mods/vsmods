# vsmods

A mod database for Vintage Story: [vsmods.download](https://vsmods.download). Not affiliated with Anego Studios.

- Works with the game's own mod installer, from Vintage Story 1.21 on. `/setup` says how to point the game here. It answers the same requests as the official Mod DB, and passes on requests for mods it does not have.
- Nothing is uploaded here. A mod, its versions, files, images and comments are on the official Mod DB, and a listing here is kept up to date with it. Downloads go there and count there.
- Only mods whose authors imported them and declared their AI usage are listed. Whoever imports a mod proves that they own it there. Usernames in use there are kept for the people who have them.
- AI usage and sexual content are declared for each version, source and licence for the mod. A new version has the answers of the one before it, and says so, until its author confirms or changes them. People choose what to show, warn about or hide.
- Each file is fetched once and checked: that it is a sound zip, its `modinfo.json`, and which compiled code and executable files it holds. The code is not analysed, and there is no virus scan. The checksum is shown.
- A mod with executable files is labelled. Its author has to say why it needs them.
- An API and an MCP server for searching, reading, following and declaring, described at `/api`. Scripts use a token, apps and assistants connect with OAuth.

TypeScript, Postgres and server-rendered HTML. No build step. It runs on Cloudflare Workers, or as a plain Node server.

## Run it

Node 24 or later.

```sh
npm ci
npm run dev
```

It opens at <http://localhost:8787> with an empty database in `.data/`. Mail is written to `.data/mail/` and not sent. Delete `.data/` to start again.

| Command | |
| --- | --- |
| `npm run check` | Types |
| `npm test` | Tests, on a Postgres inside the test process |
| `TEST_DATABASE_URL=postgres://… npm test` | The same tests on a real server. The account must be allowed to create databases |
| `npm run bundle` | Builds the Worker without deploying it |

| Folder | |
| --- | --- |
| `db/` | Schema, as numbered migrations. Never edit one that has been released |
| `src/api/` | The game's API, the REST API and MCP |
| `src/auth/` | Accounts, passkeys, authenticator apps, tokens, OAuth |
| `src/publish/` | Reading and checking a mod's file, and what its author declares |
| `src/moddb.ts`, `src/mirror.ts`, `src/regular.ts` | The official Mod DB: importing, keeping up to date, and when that happens |
| `src/pages/` | The pages |
| `src/run/` | What differs between Node and Cloudflare |

## Settings

| Name | |
| --- | --- |
| `ORIGIN` | The site's address, `https://vsmods.download` |
| `SEAL_KEY` | Made by `npm run keys`. Keep a copy: without it, nobody's authenticator app works |
| `OPERATOR`, `OPERATOR_COUNTRY`, `CONTACT_EMAIL` | Who is responsible for the site by law, and where to write. The policies show them. A live site does not start without all three; a test site, or one with `DEV=1`, shows "Not set" |
| `MAIL_FROM` | The sender's address |
| `MAIL_KEY` | A [Resend](https://resend.com) key. Not needed on Cloudflare, which sends mail itself |
| `TEST_SITE` | `1` says "test" beside the name and keeps search engines out |
| `MAX_FILE_MB` | Largest mod file that is checked. 100 unless set |
| `OFFICIAL` | The official Mod DB's address |
| `DEV` | `1` allows plain http and does not send mail |

For the Node server only: `DATABASE_URL`, `DATA` (folder for files), `PORT`, `HOST`, and `IP_HEADER` (the header in which your proxy puts the visitor's address). Images are kept on disk.

## Deployment

A push to `main` is checked, then deployed to the test site. The live site gets the same commit when a reviewer approves it in GitHub. Migrations run before the new code, so they must also suit the code that is still running: add first, remove in a later release.

The two sites share the code, the Cloudflare plan and the Postgres server. Each has its own database, files, queue and keys.

| | Live | Test |
| --- | --- | --- |
| Address | `vsmods.download` | `test.vsmods.download` |
| Worker | `vsmods` | `vsmods-test` |
| Wrangler | `--env=""` | `--env test` |
| GitHub environment | `live`, needs approval | `test` |

Setting one up, once for each site:

1. In Cloudflare: turn on R2 and the Workers Paid plan, open the Workers & Pages page once (it gives the account the `workers.dev` name that queues and schedules need), and create one Postgres server for both sites (Hyperdrive, "Create database", or any other provider).
2. `npx wrangler login`, then `npx wrangler email sending enable vsmods.download`.
3. `npm run setup -- test`, or `live`. It asks for a Cloudflare API token and the Postgres server, then makes the database, Hyperdrive, file storage, queue and keys, and stores the GitHub secrets.
4. Commit the change it makes to `wrangler.jsonc`.
5. For the live site: `npx wrangler secret put OPERATOR --env=""`, the full name of the person or company that runs it. It is a secret only to keep it out of the repository; the policies show it.

Hyperdrive's query cache is off because the site reads its own writes.

What keeps the site fast, as the database is in one place and its readers are not:

- A page for somebody without a cookie is kept near them for a minute (Workers Cache, `forEverybody` in `src/http.ts`). After that they get the old one once more while a new one is made. Each deploy starts with an empty cache. Their browser keeps it for a minute too.
- Whatever is limited is counted in the database (`count` in `src/http.ts`). There are many copies of the Worker, and each would count for itself. Cloudflare’s rate limiting binding was tried and did the same. Limits by the minute are brought together in each copy first (`src/lib/counts.ts`) and told to the database a sixtieth of the limit at a time, and each copy remembers who is over a limit, so that neither a reader nor a flood is a question to the database each time.
- Pictures are kept near readers for an hour (`keepForever` in `src/pages/files.ts`), so that one that is removed is gone within the hour. A browser that already has one keeps it.
- A page that was fetched early is used for eight seconds. Every change sets the cookie `changed` for twelve, and pages vary by cookie, so an early page from before a change is never shown.
- `tools/shelf.ts` runs before each deploy and puts the scripts and styles in `/s/<hash>/`, which browsers keep for good.
- Lists use a 640-pixel WebP of each larger image, made when it is added or within the hour (Cloudflare Images). 5,000 a month are free. After that the full image is used until the next month, and nothing is charged.
- Questions to the database that do not depend on each other are asked at the same time, and answers that are the same for everybody are kept for a minute or longer in the Worker (`src/lib/kept.ts`).
- Links are fetched when they are pointed at or touched (`public/site.js`).

## Policies

`src/pages/policies.ts` has the text, `src/policy.ts` the numbers in it: the minimum age, and how long each kind of data is kept. The code keeps to the same numbers. A change to what is stored, or for how long, changes the privacy policy too. `IN_FORCE` has the date of each policy.

## Moderation

Readers report mods, comments and users (`src/pages/reporting.ts`). Moderators and admins see them under `/moderation` (`src/pages/moderation.ts`) and can lock a mod, block a version, correct a declaration, remove a comment and close an account, and undo each of these. They can also reset a profile, and an admin can delete a mod for good: neither can be undone. `src/moderation.ts` makes the change, writes the log and sends the emails that the terms promise: what was decided, the rule and the reason. Acting needs a passkey or a two-factor code from the last hour.

- The operator is sent an email about new reports, once an hour at most.
- Only an admin can change roles, delete a mod, and act on moderators. A moderator does not see who reported them, or another moderator, and does not decide about it.
- A corrected declaration also applies to new versions, until a moderator lets the author change it. It goes when the author deletes the mod.
- The first admin is made with the workflow **Role**, which also works on the live site once somebody approves it: `gh workflow run role.yml -f site=test -f username=NAME -f role=admin`. The account has to exist.
- What is changed by hand in the database is logged too, without a name.
- Players who have a deleted mod are not warned. A lock or a block does warn them.

## Teams

`src/team.ts` has the rules, `src/pages/team.ts` the pages. Each mod has one owner, and up to 30 maintainers and contributors. A maintainer changes what is declared. A contributor is named, and can open the mod while it is private. Only the owner changes the team and deletes the mod. The owner is whoever owns the mod on the Mod DB: when that changes, the mod is hidden until the new owner imports it.

- Nobody is on a team without accepting. Queries that ask who is on a team have to look at `accepted_at`.
- Invitations end after 30 days. Somebody who declined cannot be asked again for the same time.
- A new owner starts without the old owner's API tokens for the mod and open invitations.

## The official Mod DB

`src/regular.ts` runs every ten minutes and asks for as little as it can: the 100 mods that changed last, the newest comments, and once an hour the whole list for the counts. Only mods that are listed here are then read one by one (`src/mirror.ts`), some at a time. When the Mod DB does not answer, the pauses get longer and everything here stays as it was.

- Name, summary, description, images, tags, side, links, versions, game versions, changelogs, retractions, counts and comments are the Mod DB's. AI usage, sexual content, source access, licence, category, donation link, obsolete and the reason for executable files are only here.
- A mod that two of their lists in a row do not have is asked for by itself, and hidden if it is gone. It comes back when it does there.
- A download is the address on the Mod DB that counts it, never the one of its file server.

## API and MCP

`src/api/operations.ts` has each operation once: its address, its fields, the permissions it needs, and what it does. The REST API, the MCP tools, the page `/api` and the OpenAPI document are made from that list. What each REST address answers is in `src/api/answers.ts`, and a test holds real answers against it. What changes a mod goes through `src/publish/actions.ts`, and follows through `src/talk.ts`, the same as the forms on the site.

- A token never has the powers of a moderator, and never counts as a confirmation with a passkey. Importing and deleting a mod, its team, and everything under Security exist only on the site.
- Tokens are stored as hashes. Those of an app last an hour and are renewed with a second one that works once. If that is used again later, the app is disconnected.
- An app is known by the address of its description, or by an ID from `/oauth/register`. That ID is the description itself, signed with a key made from `SEAL_KEY`, so nothing is stored for apps that nobody connects.
- AI usage and sexual content are required there too. Nothing fills them in.

## Drawings

`public/art/` is not in this repository, because the drawings are made from the game's models. They are kept in each site's own file storage, and the deploy workflow fetches them. `node tools/drawings.ts store test` (or `live`) puts them there: once before a site's first deployment, and after changing them. A local site without them shows letters instead.

## Contributing

`npm run check` and `npm test` have to pass. Report vulnerabilities [privately](SECURITY.md).

## Licence

[MIT](LICENSE). The typefaces are under the Open Font License: [Archivo](public/fonts/OFL.txt), and [Jersey 10](public/fonts/OFL-title.txt), in which `tools/title-font.py` changes three letters.
