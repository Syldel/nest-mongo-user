<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
  &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://www.mongodb.com/" target="blank"><img src="https://i.imgur.com/1KpKJEJ.png" width="120" alt="MongoDB Logo" /></a>
</p>

# 🛡️ NestJS Mongo User Microservice

<p align="center">
  <img src="https://i.imgur.com/qfrGoJ5.png" width="120" alt="User Logo" />
</p>

A lightweight, secure NestJS microservice for user management and authentication using MongoDB and JWT. Designed for crypto-related applications, it uses Wallet Addresses as primary identifiers.

## 🚀 Features

- Authentication: Secure login/register using Wallet Address and Password.
- Security: Password hashing with bcrypt and route protection via custom AuthGuard.
- Database: MongoDB integration using Mongoose.Validation: Strict DTO validation with class-validator.
- Flexibility: Dedicated field for tradingSettings to store bot strategies.
- Clean Code: Zero-tolerance ESLint configuration and strict TypeScript typing.

## 🛠️ Installation

### Clone and install dependencies:
```bash
npm install
```

Environment Setup:

Create a .env file in the root directory:
```
PORT=3000
MONGO_URI=mongodb+srv://mongo-user-dev:<password>@<cluster host>/nest-mongo-user-dev?retryWrites=true&w=majority
WORKSPACE_DATABASE=workspace-dev
JWT_USER_SECRET=<64 hex characters>
JWT_SERVICE_SECRET=<64 hex characters, another one>
JWT_EXPIRES_IN=1h
```

### Which database (since 2026-11-27)

| Who                               | Database               | Atlas user                                        |
| --------------------------------- | ---------------------- | ------------------------------------------------- |
| production (Dokku)                | `nest-mongo-user` (since 2026-12-08) | `nestuser`                          |
| local development (`.env`)        | `nest-mongo-user-dev`  | `mongo-user-dev`, `readWrite` on that database only |
| e2e tests (`npm run test:e2e`)    | `nest-mongo-user-test`, in memory | —                                      |

What the user writes and the bot never reads — the strategy library, the marketplace and the watchlist
charts — lives in a database of its own, the **workspace**, opened with the same `MONGO_URI` under
the name `WORKSPACE_DATABASE`: `workspace-dev` in development, `workspace` in production, `workspace-test`
in the e2e tests. The service refuses to start without it, on the accounts' database, or outside the same
`-dev`/`-test` rule. The Atlas user needs `readWrite` on it too (`mongo-user-dev` on `workspace-dev`). What
the bot runs or writes (accounts, pairs, decisions) stays in the accounts' database, with the sealed agent
keys.

Until 2026-12-15 that database was `strategies` (`STRATEGIES_DATABASE`). It was renamed to receive the
charts and **started empty**, the user's decision at a stage with no data worth keeping: nothing was
copied, and the old variable is no longer read (the service warns when it is still set). The procedure:
[docs/deploy-2026-12.md](docs/deploy-2026-12.md#5-la-base-workspace-étape-4a).

Until 2026-12-08 the production `MONGO_URI` named no database, so the driver opened `test`. Its accounts were
copied to `nest-mongo-user`, and `test` keeps the old ones as a fallback for two to four weeks
([docs/deploy-2026-12.md](docs/deploy-2026-12.md)). ⚠️ `test` also holds another project's `cookies`: never drop
the whole database. Until 2026-11-27 the local `.env` used the production URI, and the e2e tests created and
deleted accounts in production.

The service now checks the database before connecting (`src/database/database-target.ts`) and logs it
(`Using MongoDB database "…"`, as a warning, since production only shows warnings and errors):

- everywhere, it refuses a URI that names no database (since 2026-12-08);
- outside production (`NODE_ENV` other than `production`), it only starts on a database whose name ends
  with `-dev` or `-test`;
- in production, it refuses a `-dev` or `-test` database. `test` stays allowed when named: it is the way back.

The maintenance scripts (`set:agent-key`, `set:roles`, `unlock:login`, `migrate:pairs`) boot the same module, so they follow the same
rule. To run one against production on purpose, say so in the command, with the production URI and the
production workspace. Close that terminal afterwards: the variables stay set in it.

```powershell
$env:NODE_ENV='production'; $env:MONGO_URI='<production URI>'; $env:WORKSPACE_DATABASE='workspace'; npm run set:agent-key
```

⚠️ Isolating the database does not isolate the exchange: the dev copy of an account keeps its sealed
agent key, so a local gateway can still sign real Hyperliquid orders.

### Tests

```bash
npm test           # unit tests, no database
npm run test:e2e   # the whole AppModule, on a throwaway in-memory MongoDB
```

The e2e tests never touch Atlas. `test/setup/mongo-memory.global-setup.ts` starts a real `mongod`
(`mongodb-memory-server`, MongoDB 8.0.40) as a one-member replica set — the watcher opens a change stream
— and sets `MONGO_URI` before the app reads `.env`. Webhook targets are emptied, so a test write never
wakes a local bot. Each test file then refuses to run on anything but that in-memory database
(`test/setup/in-memory-database-only.ts`).

The `mongod` binary is downloaded once by `npm install` into `node_modules/.cache/mongodb-memory-server`
(a ~820 MB zip on Windows, 74 MB once extracted; about 80 MB on macOS, 130 MB on Linux). An install with
`--ignore-scripts` skips it: run `node node_modules/mongodb-memory-server/postinstall.js` to fetch it.

The MongoDB version is pinned in `package.json` (`config.mongodbMemoryServer.version`) to the one Atlas
runs: **8.0.40**, read in the Atlas console on 2026-12-14. A newer test database would accept a feature that
Atlas lacks. That was the case until that day: the tests ran on 8.2.6, the default of the library, which
also changes with its upgrades (8.3.16 in 12.0.0).

⚠️ Nothing detects an Atlas upgrade: when the cluster changes version, move the pin by hand. Then fetch the
new binary with the `postinstall.js` command above; otherwise the first `test:e2e` run downloads it. An
`npm install` that has nothing to install does not.

`test:e2e` runs Jest with `--experimental-vm-modules`. Since the driver 7.8.0 (2026-11-05), the MongoDB
client loads its `os` adapter with a dynamic `import()`, which Jest refuses without that flag. The
driver swallows the failure and sends an empty client metadata document, and the server rejects the
handshake (`Missing required sub-document 'driver'`). From that day until 2026-11-27 the e2e tests
could not connect to any database, unnoticed because the CI does not run them.

Generate each JWT secret with the command below. The service refuses to start unless both are exactly
64 hex characters: a passphrase can be guessed offline from any token a user receives.
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

🚦 API Endpoints

```bash
curl -X POST http://localhost:3000/auth/login \
     -H "Content-Type: application/json" \
     -d '{
       "walletAddress": "0x1234567890abcdef1234567890abcdef12345678",
       "password": "secure_password_123"
     }'
```

Note: This returns an access_token. Use it in the following steps.

```bash
curl -X GET http://localhost:3000/auth/me \
     -H "Authorization: Bearer VOTRE_TOKEN_JWT" \
     -H "Content-Type: application/json"
```

### Pairs (since 2026-12-01)

A pair of the bot is one document of the `pairs` collection, written one at a time with the version the
client believes current. `PATCH /auth/strategy`, which rewrote all of `tradingSettings` at once (and let a
device silently erase what another had just set), answers `410 Gone`.

| Route                                 | Body → answer                                   |
| ------------------------------------- | ----------------------------------------------- |
| `GET /pairs`                          | → the account's pairs, in creation order        |
| `POST /pairs`                         | `{ exchange, pair }` → `201`, version 1         |
| `PUT /pairs/:id`                      | `{ pair, expectedVersion }` → the next version  |
| `DELETE /pairs/:id?expectedVersion=n` | → `204`                                         |
| `PATCH /exchanges/:exchange`          | `{ enabled }` → the exchange switch, alone      |

All take a user token; the owner is always the token's. A stale version answers `409 STALE_VERSION` with
what the account holds (`current: null` if the pair was deleted elsewhere); a name already used on the
exchange answers `409 PAIR_NAME_TAKEN`. The contract — types, error bodies and the checks the app applies
too — is `exchange-pairs.ts` in `@syldel/trading-shared-types`.

`GET /auth/me` and `GET /internal/users` still serve the pairs inside `tradingSettings.<exchange>.pairs`,
in the `IExchangePair` shape plus, since 2026-12-10 (contract 0.49.0, `BotPair`), each pair's `id` and
`version`: the bot will record which version of which pair a decision was taken with.

A pair may carry the library document its strategy was taken from (`provenance`: `strategyId`, `version`,
`name`, contract 0.43.0). `GET /pairs` returns it; `tradingSettings`, hence the bot, never does
(`botPairOf`). A write without it unlinks the pair.

#### The history of the pairs (since 2026-12-10)

Step 2 of the bot's trade history (`hyperliquid-mobile/docs/roadmap.md`). Nothing reads it yet: it records.

- **`pair_versions`**: every version a write replaces or a deletion removes, copied whole (strategy and
  provenance included), with the period it was the current one — from its `storedAt` to `validTo` — and
  `endedBy` (`replaced` or `deleted`). The current version stays in `pairs`. The model is SQL Server's
  system-versioned temporal tables (`src/pairs/pair-version.schema.ts`).
- **`exchange_switches`**: one row per accepted `PATCH /exchanges/:exchange`, with the value before it
  (`from`, `null` when there was none) and after it (`to`).

**Neither ever blocks the write.** The history is written after the pair or the switch, and a failure is
logged as an error (a lost pair version with its whole content) instead of refusing the write: disabling a
pair must never depend on its history. A lost row shows: the versions of a pair follow each other without a
gap, and a switch row's `from` is the previous row's `to`. History starts at deployment: a pair at version 7
then has no archive for versions 1 to 6. Deleting an account removes its history with its pairs.

Proven by mutation on 2026-12-10: skipping an archive, the journal or the bot refusal, letting an archive or
journal failure through, ending a period at another instant, reading the switch after the write, keeping the
pair `_id` in the archive, dropping the unique index or keeping the history on account deletion: each of the 15
mutations fails at least one test of `test/pairs.e2e-spec.ts` or of the assembly spec.

#### The bot's decisions (since 2026-12-11)

Step 4a of the bot's trade history. The bot sends here each order it sends at market on a signal — an entry,
an exit — with why it took it: the cause, the trace of the rule as its engine read it on the decision candle,
the `oid` of each attempt and what filled. The contract is `BotDecision` in `@syldel/trading-shared-types`
(`bot-decision.ts`), which says why it is stored rather than recomputed: Hyperliquid keeps 5,000 candles.

- **`POST /internal/bot-decisions`**, batches of 1 to 100, with a service token of scope `decisions:write`
  and nothing else: the token that reads the accounts cannot write here, and this one reads nothing. No read
  route yet (step 5).
- **`bot_decisions`**: one document per decision, its `id` stored as `decisionId` under a unique index, plus
  `receivedAt` — the gap with `sentAt` shows a delayed send.
- **A decision sent again is not an error.** The bot keeps what was not acknowledged and sends it again; a
  known `id` is counted in `duplicates` (`201 { stored, duplicates }`), never stored twice.
- **A faulty batch is refused whole** (`400 INVALID_BOT_DECISIONS`, with the issues and the place of each
  decision at fault), by `checkBotDecisionBatch`: shape, size, and that the trace matches the cause. What a
  rule means is not judged here — it belongs to the bot.
- **An unknown result is stored as `null`** on both `filledBase` and `fullyFilled` (shared types 0.55.0, since
  2026-12-12): the bot sent the order and never got a clear answer. Never `0` or `false`, which would state that
  nothing filled; a `null` on one of the two only is refused.
- Deleting an account removes its decisions with its pairs.

⚠️ Deploy this service **before** a bot on shared types 0.55.0: an older one refuses a decision with an unknown
result (400), and the bot drops what is refused.

Proven by mutation on 2026-12-11: an ordered insert (a duplicate stops the rest of the batch), keeping the
decisions on account deletion, accepting the token that reads accounts, storing a faulty batch: each of the 4
mutations fails at least one test of `test/bot-decisions.e2e-spec.ts`.

**This service depends on `@syldel/trading-shared-types` for the account contract only.** Its catalogue
and the validation of what a strategy means belong to the bot; `src/testing/shared-types-imports.spec.ts`
lists the only values that may be imported.

The package is pinned by git tag and builds its `dist/` in its `prepare` script at install. That script is
approved in `allowScripts`, **pinned to the tag's commit**: after moving to a new tag, approve it again.

```bash
npm install github:Syldel/trading-shared-types#vX.Y.Z
npm install-scripts approve @syldel/trading-shared-types
```

npm 11.19 still runs an unapproved script and only warns; a stricter npm would install the package
without `dist/`.

#### Moving the pairs out of `tradingSettings`

```bash
npm run migrate:pairs             # dry run: says, account by account, what would move
npm run migrate:pairs -- --apply  # writes it
```

All or nothing per account: a single refused pair (an older shape, a duplicate name) leaves the account
untouched, and the output names why. Nothing is rewritten or dropped. It can be run again. Until an
account is migrated, `/auth/me` still serves its pairs from `tradingSettings` and every pair write is refused
with `409 PAIRS_NOT_MIGRATED`. **`/internal/users` refuses the whole list** with the same code, naming each
such account, since 2026-12-10: those pairs have no `id` nor `version`, and the bot keeps the last list it
read rather than silently losing an account. ⚠️ The `/auth/me` fallback goes with the cleanup of
[docs/deploy-2026-12.md](docs/deploy-2026-12.md).

In production, in this order: deploy the service, run the migration with the production URI, then ship the
app ([docs/deploy-2026-12.md](docs/deploy-2026-12.md)). An older app build fails loudly on `410` at its first save.

### Strategy library (since 2026-12-01)

The user's strategies, stored by the app and synchronised between devices (step 5b of
`hyperliquid-mobile/docs/strategies/strategy-model.md`). The `strategies` module keeps the workspace database and
imports nothing from the accounts but the auth guard, so that it can become a service of its own one day.

| Route                                      | Body → answer                                             |
| ------------------------------------------ | --------------------------------------------------------- |
| `GET /strategies`                          | → every document of the account, deletion traces included |
| `PUT /strategies/:id`                      | `{ document, expectedVersion }` → the stored document     |
| `DELETE /strategies/:id?expectedVersion=n` | → the deletion trace                                      |

- **One document per id, no history**: a write replaces the content, `version` only counts. `expectedVersion`
  is `0` for a first write; any other value than the stored version answers `409 STALE_VERSION` with what the
  account holds.
- **`forkedFrom`, the origin of a copy imported from the marketplace, is set by the account only** (contracts
  0.46.0 and 0.47.0): when it imports (see Marketplace), never through `PUT`. A new document that carries one, a
  write that changes it, or one that adds it to a document stored without, answers `400 INVALID_STRATEGY_DOCUMENT`
  with `FORKED_FROM_SET_BY_ACCOUNT`, naming the stored origin; a write that omits it keeps it; a stale version
  answers `409` first. The check is part of the single Mongo write. Measured on 2026-12-02 against 0.45.0: an app
  that did not know the field lost it on every edit.
- **A deletion marks the document** (`deletedAt`, content kept, next version) so the other device learns it.
  Writing at the trace's version brings it back. Deleting a trace again at its version returns it unchanged.
- **Traces are purged by MongoDB** 90 days after `deletedAt` (`STRATEGY_TRACE_RETENTION_DAYS`), through a TTL
  index; live documents (`deletedAt: null`) are never touched. Measured in the e2e tests, not only declared.
- The service checks the shape and size of a document only: a draft is accepted. What a strategy means belongs
  to the bot. The contract is `strategy-library.ts` in `@syldel/trading-shared-types`.
- Deleting an account (`DELETE /internal/users/by-wallet/:wallet`, outside production) removes its whole
  library, traces included.
- **The mechanism is shared since 2026-12-15** (`src/versioned-documents/versioned-document-store.ts`): the
  single conditional write, the creation as an insert, the traces, the limit and the owner check, so that the
  watchlist charts do not copy them (step 2 of `hyperliquid-mobile/docs/watchlist/account-sync.md`).
  `StrategiesService` keeps what is the library's own: its contract checks, the words of its refusals, and
  `forkedFrom`. `test/versioned-document-store.e2e-spec.ts` proves the mechanism on a collection that is not
  the library.

### Marketplace (since 2026-12-02)

Step 5e of `hyperliquid-mobile/docs/strategies/strategy-model.md`. Published strategies live in their own collection,
`published_strategies`, in the workspace database: one frozen document per published version. The contract is
`strategy-marketplace.ts` in `@syldel/trading-shared-types` (since 0.45.0).

| Route                              | Permission           | Body → answer                                                |
| ---------------------------------- | -------------------- | ------------------------------------------------------------ |
| `GET /marketplace`                 | any signed-in user   | → the latest version of every published listing              |
| `POST /marketplace`                | `strategy:publish`   | `{ strategyId, version }` → the version published             |
| `DELETE /marketplace/:publishedId` | `strategy:unpublish` | → the latest version, unpublished                            |
| `POST /marketplace/:publishedId/import` | any signed-in user | `{ id, version }` → the copy stored in the importer's library |

- **The account publishes what it stores**: the body names a document of the publisher's library and the version the
  app read; the content copied is the one stored at that version. Another version, a deleted or unknown document:
  `409 STALE_VERSION` with what the account holds.
- **The published description is the document's own** (contract 0.48.0). A document without one, or with a blank one,
  is not published: `409 DESCRIPTION_REQUIRED`. A body that still carries a description is refused (`400`), never
  ignored.
- **One listing per source document** (`pub_…`), versions numbered 1, 2, 3. Sending the same publication again returns
  the existing version (`200`). Two publications at the same instant are told apart by a unique index
  (`409 PUBLISH_CONFLICT` when they copied different content).
- The author is the account name as the database holds it, never the token's. The source document is shown to its
  author only.
- Unpublishing marks the listing and erases nothing; publishing again reactivates it with a new version. Deleting an
  account removes its publications; copies others imported stay theirs.
- **The account imports what it publishes** (contract 0.47.0): an import names the listing, the version the app shows
  and the id the copy takes. The account copies the published content into the importer's library at version 1 and
  sets the copy's origin (`forkedFrom`) itself. Only the latest version of a published listing: an older one answers
  `409 STALE_PUBLISHED_VERSION` with the listing as shown now, an unpublished or unknown listing `404`. The id is the
  idempotency key: the same import sent again answers `200` with the copy, edited since or not, even if the listing
  moved on; an id holding anything else answers `409 STALE_VERSION`.
- No anonymous route: the service that keeps the agent keys opens nothing public.

### Watchlist charts (since 2026-12-15)

Each chart of the watchlist, synchronised between devices (step 4b of
`hyperliquid-mobile/docs/watchlist/account-sync.md`): collection `chart_layouts` in the workspace database, built on
the same mechanism as the library. The contract is `chart-layout.ts` in `@syldel/trading-shared-types` (since
0.56.0); the module imports nothing from the accounts but the auth guard.

| Route                                           | Body → answer                                          |
| ----------------------------------------------- | ------------------------------------------------------ |
| `GET /charts`                                   | → every chart of the account, removal traces included |
| `PUT /charts?coin=<pair>`                       | `{ document, expectedVersion }` → the stored chart    |
| `DELETE /charts?coin=<pair>&expectedVersion=n`  | → the removal trace                                    |

- **The pair is the identity, and travels in the query, never the path**: every spot pair has a `/` (`HYPE/USDC`,
  361 of 361 measured on 2026-12-15) and a HIP-3 pair a `:` (`xyz:BRENTOIL`). Escaped or not, the account reads the
  same pair; it is compared with its case (`kPEPE` is a Hyperliquid name). A query without a pair, with two, or with
  one that does not match the document answers `400 INVALID_CHART_LAYOUT`.
- **One chart per pair and per account**, held by a unique index: two devices that add BTC write the same document,
  and the second answers `409 STALE_VERSION` with what the first stored.
- Versions, traces, revival and purge (90 days, `CHART_LAYOUT_TRACE_RETENTION_DAYS`) are the library's. At most
  `MAX_CHART_LAYOUTS` (200) charts per account, traces included: `409 CHART_LAYOUTS_FULL`.
- **The account checks the envelope only** (pair, interval, dates, schema version, size): the chart's configuration,
  `layout`, is stored as written and never read. It belongs to the app.
- Deleting an account (`DELETE /internal/users/by-wallet/:wallet`, outside production) removes all its charts,
  traces included.
- **The browser asks again before each use of the list, and the app has nothing to do** (2026-12-21): `GET /charts`
  answers `Cache-Control: no-cache` and carries the weak ETag Express computes on the body. The browser keeps the
  list, sends that ETag back by itself, and takes a `304` without a body when nothing changed. Without the header, a
  cache may decide on its own how long the list stays valid (RFC 9111 § 4.2.2), on an address two wallets share.
  Both are pinned by `test/charts.e2e-spec.ts`, so that an Express update or an `etag` setting cannot remove them
  silently.
  ⚠️ The other lists of the account (strategies, pairs, marketplace) do not send the header yet. Chromium asks again
  all the same (measured on 2026-12-21 on a list without it), but the standard does not guarantee it.
- **CORS keeps a preflight for two hours** (`src/cors-options.ts`, 2026-12-21, for every route): the app comes from
  another origin with a token, so the browser asks for permission before each request, and keeps the answer five
  seconds by default. Three reads seven seconds apart: six requests without it, four with it.

### Roles and permissions (since 2026-12-01)

Step 5d of `hyperliquid-mobile/docs/strategies/strategy-model.md`, "Publier : un rôle et des droits". An
account carries **roles** (`User.roles`); what each role gives is written in the code
(`src/auth/permissions/account-roles.ts`): `admin` → `strategy:publish`, `strategy:unpublish`.

- **Only `npm run set:roles` writes roles**, never a route: it finds the account (id, wallet or username),
  shows its roles and permissions, grants or revokes one, asks to confirm, and reads the result back.
- **A route requires a permission, not a role**: `@RequirePermission('strategy:publish')`, with
  `UserAuthModule` and `PermissionsModule` imported by the controller's module. A missing permission answers
  `403 PERMISSION_REQUIRED` naming it (`PermissionRequiredBody`), and is logged with the account's name as
  the database holds it.
- ⚠️ **Roles are read from the database on every protected request, never from the token**:
  `JWT_USER_SECRET` is shared with the gateway and the bot, which signs user tokens itself
  ([docs/service-tokens.md](docs/service-tokens.md)), so a role written into a token could be forged. A
  revoked role stops granting on the next request. Proven in `test/permissions.e2e-spec.ts`.
- **Roles never leave the service** (`select: false`): `GET /auth/me` answers the `permissions` they give
  (`AccountProfile` in `@syldel/trading-shared-types` 0.44.0), and `/internal/users` neither. An unknown
  role in the database gives nothing and is logged.

The marketplace routes (step 5e) are the first to require one.

## 🛡️ Security Best Practices
Type Safety: Custom AuthGuard and Request interfaces ensure no any types are used in sensitive authentication logic.

Validation: Wallet addresses are validated via Regex (/^0x[a-fA-F0-9]{40}$/).

Service tokens share one secret between the three services, and a service token carries its own
scopes. This is a known, deliberate gap: see [docs/service-tokens.md](docs/service-tokens.md) for why
it stays for now, and when it must be revisited.

Passwords are hashed with bcrypt (cost 10), capped at 72 bytes. Moving to Argon2id is planned, without
urgency: see [docs/password-hashing.md](docs/password-hashing.md) for why not now, and what would make it urgent.

📦 Production Build

```bash
npm run build

# run in production mode
npm run start:prod
```