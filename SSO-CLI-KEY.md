# Change spec: SSO login stores a minted `nori_` key

**Repo:** `nori-skillsets-v2` (client) — the _consuming_ half.
**Paired change:** `nori-registrar-v2/SSO-CLI-KEY.md` (registrar — the new
`POST /api/auth/cli-key` mint, the _enabling_ half).
**Cross-repo context:** `../INTEGRATION-GAPS.md`.

## Intent

`nori-skillsets login --google` / `--email` should leave the CLI able to do everything —
search, download, sync, publish, submit.

Today the SSO paths store the **raw Firebase ID token** as the credential
(`src/commands/login.ts:171,220` → `storeCredentials` → `saveCredentials`) and send it as
`Authorization: Bearer` on every route (`src/core/registrar.ts:119,265,377,480,571,648`). The
registrar accepts that token on writes but its read gate rejects it, so `search`/`download`/
`sync` fail. Fix: after SSO, **exchange the Firebase token for a durable `nori_` key** (new
registrar endpoint) and store _that_. `credentials.token` then becomes a `nori_` key for all
three login methods, and every route accepts it.

## Depends on

The registrar exposing `POST /api/auth/cli-key` (see the paired doc). **This client change is
inert without it.** Contract, restated so both repos share one spec:

```
POST /api/auth/cli-key
  Request:      { idToken, name? }
  Response 201: { token: "nori_<org>_<hex>", keyPrefix, name, createdAt, expiresAt? }
  401 unverifiable idToken · 403 not an org member · 404 not configured
```

## Changes

### `src/core/auth.ts` — add the exchange

Add `mintApiKey(registrar, idToken, name, fetcher = fetch)`, following the same
discriminated-union + `Fetcher`-DI pattern as `exchangeSession` (`auth.ts:50-89`):

- `POST ${registrar}/api/auth/cli-key` with JSON `{ idToken, name }`.
- `201` → `{ ok: true, token: body.token }`.
- `401`/`403` → `{ ok: false, code: "AUTH_FAILED", message }`; otherwise
  `{ ok: false, code: "NETWORK_ERROR", message }`.

This replaces the role `exchangeSession` played for the CLI — that call returned a `Set-Cookie`
the CLI discarded (`auth.ts:50-89`). `exchangeSession` can be deleted once nothing calls it.

### `src/commands/login.ts` — store the key, not the idToken

In `emailPasswordLogin` (`login.ts:130-172`) and `googleLogin` (`login.ts:174-221`), after the
`idToken` is obtained, replace the `exchangeSession(...)` + `storeCredentials(registrar,
idToken, "email"/"google", env)` pair with:

```ts
const minted = await mintApiKey(registrar, idToken, `cli:${os.hostname()}`, fetcher);
if (!minted.ok) return { ok: false, code: minted.code, message: minted.message };
return storeCredentials(registrar, minted.token, "google" /* or "email" */, env);
```

(`os` is a node builtin — add the import.) `storeCredentials` (`login.ts:382-399`) then always
persists a `nori_` key. The `--token` paste path (`storeApiToken`, `login.ts:367-380`) is
unchanged — it already validates and stores a key. Optionally run the minted key through
`isValidApiToken` (`src/core/apiToken.ts`) as a defensive check before storing.

### `src/commands/logout.ts` — optional server-side revoke

If the registrar builds the revoke route, call it best-effort (resolve credentials → POST the
token) before `clearCredentials`. Otherwise unchanged — local-only clear is correct.

## What does NOT change

- `src/core/registrar.ts` — already sends `Authorization: Bearer <token>` on reads and writes;
  the token is simply a `nori_` key now.
- `src/core/credentials.ts` — the `{ registrar, token }` schema is unchanged.
- The `--token` login path and its validation.

## Tests

- `login.test.ts`: a stubbed `--google` / `--email` login stores a `credentials.token` that is
  a `nori_` key (passes `isValidApiToken`) and is **not** the idToken; a `mintApiKey` failure
  surfaces as `AUTH_FAILED`/`NETWORK_ERROR` and writes nothing.
- `auth.test.ts`: `mintApiKey` maps 201/401/403/network to the right union arms (mirror the
  existing `exchangeSession` tests).
- End-to-end style: `login --google` (stubbed mint) then `search` succeeds against a fetcher
  stub that gates reads on the minted key.

## Docs to update

`docs.md`, `src/commands/docs.md`, `src/core/docs.md`: SSO login now stores a minted `nori_`
key (all three login methods converge on a key). Drop the "stores a short-lived, un-refreshed
Firebase ID token / ~1h expiry known-limitation" language in `CURRENT-PROGRESS.md` and
`RESEARCH-NOTES.md`.

## Out of scope

- Registrar-side work (the mint + optional revoke endpoints) — paired doc.
- Any Firebase token refresh — no longer needed; the durable credential is an opaque key with
  nothing to refresh.
