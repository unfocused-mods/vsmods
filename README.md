# vsmods

A mod database for Vintage Story: [vsmods.download](https://vsmods.download). Not affiliated with Anego Studios.

- Works with the game's own mod installer. It answers the same requests as the official Mod DB, and passes on requests for mods it does not have.
- AI usage, source, licence and sexual content are declared for every release. People choose what to show, warn about or hide.
- Two-factor authentication is required to publish. Every file is scanned and signed.
- An open API and an MCP server, described at `/api`.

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
| `src/api/` | The game's API, the public API and MCP |
| `src/auth/` | Accounts, passkeys, authenticator apps |
| `src/publish/` | Reading, scanning and publishing a mod |
| `src/pages/` | The pages |
| `src/run/` | What differs between Node and Cloudflare |

## Settings

| Name | |
| --- | --- |
| `ORIGIN` | The site's address, `https://vsmods.download` |
| `SEAL_KEY`, `SIGNING_KEY` | Made by `npm run keys`. Keep a copy: without `SEAL_KEY`, nobody's authenticator app works |
| `MAIL_FROM` | The sender's address |
| `MAIL_KEY` | A [Resend](https://resend.com) key. Not needed on Cloudflare, which sends mail itself |
| `TEST_SITE`, `TEST_PASSWORD` | `TEST_SITE=1` asks every visitor for the password and keeps search engines out |
| `MAX_FILE_MB` | Largest mod. 100 unless set |
| `OFFICIAL` | The official Mod DB's address |
| `DEV` | `1` allows plain http and does not send mail |

For the Node server only: `DATABASE_URL`, `DATA` (folder for files), `PORT`, `HOST`, and `IP_HEADER` (the header in which your proxy puts the visitor's address). Uploads are kept on disk.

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

1. Database: `create database vsmods_test;` and `revoke connect on database vsmods_test from public;`. Give each site a role of its own that owns only its own database.
2. Cloudflare:

   ```sh
   npx wrangler hyperdrive create vsmods-test --connection-string="postgres://…" --caching-disabled
   npx wrangler r2 bucket create vsmods-test-files
   npx wrangler queues create vsmods-test-downloads
   npx wrangler email sending enable vsmods.download
   npm run keys
   npx wrangler secret put SEAL_KEY --env test
   npx wrangler secret put SIGNING_KEY --env test
   npx wrangler secret put TEST_PASSWORD --env test
   ```

   Put the Hyperdrive id in `wrangler.jsonc`. `TEST_PASSWORD` is for the test site only.
3. GitHub, in the site's environment: secrets `DATABASE_URL` and `CLOUDFLARE_API_TOKEN`. The token needs Workers Scripts, Workers R2 Storage, Queues and Hyperdrive on the account, and Workers Routes on this one zone. Nothing else.
4. GitHub, for the repository: variable `CLOUDFLARE_ACCOUNT_ID`, then `DEPLOY_TEST` or `DEPLOY_LIVE` set to `true`.
5. After the first deployment, `DATABASE_URL=… npm run sync` adds game versions and reserves the mod ids in use on the official Mod DB. The site repeats this daily.

Hyperdrive's query cache is off because the site reads its own writes.

## Drawings

`public/art/` is not in this repository, because the drawings are made from the game's models. Without them the site shows a letter instead.

## Contributing

`npm run check` and `npm test` have to pass. Report vulnerabilities [privately](SECURITY.md).

## Licence

[MIT](LICENSE). The Archivo typeface is under the [Open Font License](public/fonts/OFL.txt).
