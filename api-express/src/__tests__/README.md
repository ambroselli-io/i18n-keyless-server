# api-express test suite

Characterisation tests: they describe what the API **does today**, not what it ideally
should do. They existed so the v3 language migration (48 languages, one `Translations`
table, `source_lang` as data) could be verified as behaviour-preserving. A test failing after
a refactor means production behaviour changed — decide deliberately, don't "fix the test".

The migration has landed. What that changed in this suite is recorded under
[The v3 migration](#the-v3-migration) below.

## Running

```bash
npm test              # once
npm run test:watch    # watch
npm run test:coverage # with a coverage table
```

The suite creates and migrates its own Postgres database, `i18nkeyless_test`, on first run
(`helpers/globalSetup.ts`). Override with `TEST_POSTGRES_URL`. It is **never** the dev
database: every test truncates every table.

## Layout

| File | Covers |
|---|---|
| `auth.test.ts` | `withBearerToken`, the demo key origin allow-list, `userCount` |
| `middlewares.test.ts` | `catchErrors`, `notFound`, `sendError`, `userCount`, passport, cookies |
| `concurrency.test.ts` | racing writes of the same key (see below) |
| `v2-wire-contract.test.ts` | **the v2 backwards-compatibility gate** (see below) |
| `v3-wire-contract.test.ts` | the v3 dialect, and the `Version` header negotiation between the two |
| `translate-get-lang.test.ts` | `GET /translate/:lang` — the react SDK dictionary |
| `translate-get-all.test.ts` | `GET /translate/` — the node SDK all-languages payload |
| `translate-post.test.ts` | `POST /translate`, French primary |
| `translate-post-english.test.ts` | `POST /translate`, English primary (the duplicated half) |
| `translate-last-used.test.ts` | `POST /translate/last-used-translations` |
| `ai-translation.test.ts` | `utils/aiTranslation` — prompt, ISO remap, billing |
| `project-translations.test.ts` | `GET/PUT/DELETE /project/translations` |
| `project-members.test.ts` | `GET /project`, members, add/remove |
| `user.test.ts` | `/user/connexion`, `/user/me`, `/user/logout`, `/users/count`, `/` |
| `instance.test.ts` | `GET /instance`, the first-account setup, admins, `POST /project`, pause/resume, the licence format |
| `instance-settings.test.ts` | the instance settings (`service/instance-settings.ts`): environment over file, `settings.json`, `GET`/`PUT /instance/settings`, the AI check, the licence gate, the public URL learnt from the first sign-up |

## Conventions

- **Fixtures speak the language the tests are written in.** `createFrenchRow(key, { fr:
  'Bonjour', cn: '你好' })` still reads that way after the storage moved to `source_lang` /
  `source_text` / `t_<lang>` columns — `helpers/factories.ts` maps it, in either dialect.
  Assertions that read a row back use `findRow`, and `asV2Row` renders one through the very
  serializer a v2 client is answered with.
- **No production code was changed to make these pass.** `helpers/app.ts` rebuilds the
  middleware stack from `src/index.ts` because `index.ts` calls `app.listen()` at import
  and exports nothing.
- **Every outbound side effect is mocked**: Mistral (`~/utils/aiTranslation` or the `ai`
  package), Sentry. The product itself sends no email and bills nothing: invitations come
  back in the response, and billing lives in the shop (`app-tanstack`).
- **The rate limiter is globally stubbed** in `helpers/setup.ts`. The real limit is 100
  requests / 10s per IP and the suite would otherwise assert against 429s.
- The dashboard sends the project key in `Authorization: Bearer …` and the user JWT in a
  **cookie** — one header cannot carry both. See `helpers/jwt.ts`.

## Fixed, and now guarded by regression tests

1. **`withBearerToken` returned 500, or hung, instead of 401.** Every rejection passed a
   bare string to `next()`, so `err.status` was undefined and `sendError` fell through to
   500 — and Sentry was paged for ordinary bad credentials. Worse, an `Authorization`
   header with no space made `split(' ')[1]` undefined, which reached Prisma, rejected, and
   (unwrapped) left the request with no response at all. It now returns a clean 401 in
   every case, and the middleware is wrapped so infrastructure failures still answer.
2. **The key-length message advertised 1000 while the guard tripped at 2000.** Message
   corrected to 2000; a test asserts the two agree.
3. **`POST /translate` ended with an unreachable `400 Invalid primary language`** — the
   zod schema pins `primaryLanguage` to `'fr' | 'en'` and both branches return before it.
   Replaced with a throw, so reaching it is reported as the programming error it would be.
4. **`withPrivateKey` was mounted on no route.** Deleted (recoverable from git history).

## Behaviour these tests pin, that surprised us

1. **`GET /translate/` leaves the primary language dictionary empty** unless the primary is
   also listed in `supported_languages`: the payload is seeded with `{ [primary]: {} }` but
   the fill loop iterates `supportedLanguages` only. Harmless in the regular flow — a
   missing entry falls back to the key, which IS the source text — but a node client cannot
   resolve a **UGC** string in the primary language, because there the row key is an AI
   translation rather than the text the client holds.
2. **`GET /project` writes.** While recomputing counts it DELETES rows duplicating an
   existing `(source text, context)` pair, and rows whose source text is empty. A read
   endpoint with a destructive side effect.
3. **Project team management authorises on ownership, not membership**
   (`req.user.email === apiKeyInfos.email`, the email on the api key row). The owner can
   add and remove anyone; a plain member listed in `UserProjects` cannot.
4. **`primary_language` is a free-form column**, so values outside `fr|en` are
   representable even though `POST /translate` will not write one. Both GET endpoints
   answer `400 Invalid primary language` for those.

## Concurrency

`POST /translate` is check-then-act: `findFirst` by source text, then `create` on a miss.
Two SDK clients rendering the same new string at the same moment both miss, and both insert.

**Racing with a plain `Promise.all` is not a test.** A probe fired 8 concurrent identical
requests and got 8x200 with a single row — they serialised by luck. A test built that way
passes locally, passes CI, and the bug still ships. `concurrency.test.ts` instead installs a
**barrier** on `prisma.…create` that holds every caller until N have arrived, guaranteeing
all N cleared `findFirst` while the row still did not exist. The interleaving is
deterministic instead of hoped for. Before the fix that reliably produced 1x200 and 3x500.

**The fix is not `upsert`.** Prisma's upsert is a read followed by a write, so it leaves
exactly the same gap — it moves the race rather than closing it. Instead the insert is
allowed to fail and the loser re-reads the row the winner just wrote
(`createOrReadExisting` in `translate.ts`). Recovery is deliberately narrow:

- only Prisma's `P2002` (unique violation) is recovered — any other error rethrows;
- if the re-read finds nothing, the original error rethrows, because then the conflict was
  not the one we can recover from.

What the tests now pin:

- all 4 racers get a 200, all receive **the same row id**, and exactly **one row** exists;
- the same holds on the English table;
- a non-unique failure still surfaces as a 500;
- a `P2002` whose re-read comes back empty still surfaces as a 500;
- the race is first-write only — once the row exists, concurrent requests all succeed;
- different keys, and the same key in different namespaces, never collide.

## Verifying the tests themselves

A characterisation test that has only ever passed is unverified — it may simply mirror the
code, bugs included. Three checks are used here, in increasing order of how hard they are
to fool:

1. **Revert the fix, watch it fail.** Every fix in this suite was demonstrated failing
   before being fixed. Reverting `withBearerToken.ts` fails 6 tests (the hang test takes
   30s, reproducing the hang); reverting `translate.ts` fails 10 across 3 files.
   `git stash` a source file and run the suite to reproduce.

2. **Audit for weak assertions.** `expect(status).toBeGreaterThanOrEqual(400)` cannot tell
   a clean 401 from a crash. There were 13; pinning them to exact codes revealed 5 that
   return **500**, two of which are defects (cross-tenant PUT/DELETE, and a bad Stripe
   webhook signature that Stripe will retry forever because 5xx is retryable).

   ```bash
   grep -rn "toBeGreaterThanOrEqual(400)\|toBeTruthy()" src/__tests__
   ```

3. **Mutation testing** — the one the author cannot game, because the mutations are not
   chosen by hand.

   ```bash
   TEST_POSTGRES_URL=postgresql://postgres@localhost/i18nkeyless_mutation npx stryker run
   ```

   The first run scored **75.97%** on `translate.ts` (550 killed, 170 survived). The most
   valuable survivors were in the newest code — the `P2002` guard in `createOrReadExisting`
   — where `true && …code === 'P2002'` survived, because the two negative tests both ended
   in a 500 and so could not tell "not a unique violation" from "re-read found nothing".
   Four tests were added for the distinguishing case (a non-P2002 failure where the re-read
   *would* have succeeded), verified to kill those mutants.

   Remaining survivors are dominated by `StringLiteral` (43) and `ObjectLiteral` (35) — log
   messages and response fields no assertion reads. Worth revisiting when those payload
   fields start mattering; not worth chasing to 100%.

Run mutation testing on a **separate database** as shown: each vitest invocation owns
`i18nkeyless_test_<pid>` and drops it on teardown, but a hand-set `TEST_POSTGRES_URL` keeps
two toolchains from sharing one.

## The v2 backwards-compatibility gate

`v2-wire-contract.test.ts` is the check that the v3 core bump does not break clients still
running v2. It hard-codes the exact bytes a v2 SDK puts on the wire — the 19 v2 language
codes, `Version: 2.6.2`, the legacy flat usage payload — and **deliberately does not import
anything from `i18n-keyless-core`**.

That last point is the whole design. Every other test also uses literal codes, but this one
must: if it imported `AVAILABLE_LANGS`, the constant would change under the assertions
during the upgrade and the file would keep passing while real v2 clients broke.

It covers the two codes that actually move, `cn` -> `zh-Hans` and `cz` -> `cs`, at the HTTP
boundary:

- `POST /translate` accepts all 19 v2 codes, and `cn` / `cz` specifically;
- values sent as `cn` / `cz` are stored and readable back;
- a v2 UGC request with `originLanguage: 'cn'` works;
- `GET /translate/:lang` serves every v2 code without a 400;
- `GET /translate/` keys the payload with `cn` / `cz`, **not** `zh-Hans` / `cs` — a v2 node
  client drops language codes it does not recognise, so emitting v3 codes to it silently
  loses those languages;
- the legacy flat `translationsUsage` payload still stamps `last_used_at`.

**How it was used during the upgrade:** it passed against core 2.6.0, and it passes against
core 3.0.0. Red means production v2 clients are broken. It is not a test to fix — it is the
thing being protected. Green means the ingress normalisation and the response dialect
negotiation are both doing their job.

Two of its assertions read the database rather than the wire (`cn` / `cz` stored and read
back, and the `last_used_at` stamp). Those now go through `findRow` / `asV2Row` instead of
`prisma.translationsPrimaryFrench`, because that table is no longer what the API writes.
`asV2Row` deliberately renders the row with the **production** serializer, so a broken code
mapping fails the gate instead of being papered over by a hand-written one in the test.

## The v3 wire contract, and the negotiation

`v2-wire-contract.test.ts` cannot fail on its own if the `Version` header is ignored — a
backend that answered everyone in v2 codes would keep it green. `v3-wire-contract.test.ts`
is the other jaw of the vice: it pins the v3 codes, and asserts that **one** stored row
comes back keyed `cn` / `cz` to a client sending `Version: 2.6.2` and keyed `zh-Hans` / `cs`
to one sending `Version: 3.0.0`. Drop the negotiation and one of the two files goes red.

It also pins the things only v3 can do: a primary language outside `fr | en`, the 29
languages v2 never had, and `id` — Indonesian, whose code collides with the row's own `id`
on the wire. The numeric id wins there; Indonesian is still served by both dictionary
endpoints, which is where translations are actually read.

## The v3 migration

Behaviour that changed on purpose, all of it a widening:

1. **`primaryLanguage` is no longer pinned to `fr | en`.** It chose the table in v2; it is a
   column now, so any of the 48 can be the language a project is written in. Both GET
   endpoints serve such a project rather than answering `400 Invalid primary language`. The
   400 remains for a `primary_language` that is no language at all — the column is still
   free-form.
2. **`PUT` / `DELETE /project/translations/:id` no longer branch on the primary language.**
   A row is addressed by `(id, api_key)` alone. v2 branched because the primary language
   chose the table, and silently did nothing when it was neither `fr` nor `en`.
3. **Token counting collapsed onto the French variant.** The two halves disagreed: the
   French branch counted every language in `supportedLanguages`, the English one only the
   languages it had just translated. The French one is kept, because it is what
   `GET /project` recomputes `translations_llm_tokens` from.

Everything else is behaviour-preserving, which is what the other 14 files are for.
