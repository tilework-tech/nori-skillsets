# Research Notes — Registrar API Client Rewrite

## Server Endpoint Inventory (registrar-v2)

The registrar-v2 is a custom Node.js HTTP server (raw `node:http`, no Express/Hono). All routes dispatched in `server/endpoints/handler.ts`.

### Implemented Endpoints

| Endpoint                               | Method | Auth                                                | Request Body                                      | Response Shape                                                                                              |
| -------------------------------------- | ------ | --------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `/units/<type>/<name>`                 | GET    | Published=public, unpublished=admin/owner           | —                                                 | `{ unit: { path, type, name, state, versions, description, manifest, content, lock, clone, ... } }`         |
| `/units/<type>/<name>/deps`            | GET    | Same as detail                                      | —                                                 | `{ unit, commit, dependencies: [{ path, type, name, relation, floor?, version, sha, state }] }`             |
| `/units/<type>/<name>/files`           | GET    | Same as detail                                      | —                                                 | `{ unit, commit, files: string[] }`                                                                         |
| `/units/<type>/<name>/files/<subpath>` | GET    | Same as detail                                      | —                                                 | `{ unit, commit, path, content }`                                                                           |
| `/search?q=<query>&state=<state>`      | GET    | None (non-admin `state=all` narrows to `published`) | —                                                 | `{ commit, results: [{ path, type, name, state, versions, description, excerpt }], truncated, highlight? }` |
| `/publish`                             | POST   | Bearer PAT or stored PAT + session                  | `{ unit: string, cascade?: boolean }`             | `{ unit, version, tag, commit, created }`                                                                   |
| `/submit`                              | POST   | Bearer PAT or stored PAT + session                  | `{ unit: string, files: Record<string, string> }` | `{ unit, branch, commit, created, pullRequest: { number, url } }`                                           |
| `/resolve`                             | POST   | Same as unit detail                                 | `{ unit: string }`                                | `{ commit, lock, unpublished, diagnostics }`                                                                |
| `/api/auth/config`                     | GET    | None                                                | —                                                 | `{ enabled, firebase?: { apiKey, authDomain, projectId, appId, ... } }`                                     |
| `/api/auth/session`                    | POST   | None                                                | `{ idToken: string }`                             | `{ user, session: true }` + Set-Cookie                                                                      |

### NOT Implemented (described in spec only)

- `GET /units/<type>/<name>/archive?version=X` — tarball download endpoint
- API token infrastructure (`nori_<orgId>_<hex>` format)
- Organization claims / `DEPLOYMENT_ID` / `GET /api/auth/check-access`

## Error Response Envelope

All errors follow: `{ error: { code: string, message: string, diagnostics?: [], unpublished?: [], retryAfterSeconds?: number } }`

## Client Auth Pattern

- `Authorization: Bearer <token>` header — currently a GitHub PAT
- All registrar functions in current client check `!credentials.registrar || !credentials.token` and return NOT_LOGGED_IN failure
- The `repo` credential field is only used by git-dependent commands (publish, submit) which we're eliminating

## Current Client → Server Mapping (all broken)

| Client calls                            | Server expects                          |
| --------------------------------------- | --------------------------------------- |
| `GET /api/skillsets/<name>`             | `GET /units/skillset/<name>`            |
| `GET /api/skills/<name>`                | `GET /units/skill/<name>`               |
| `GET /api/subagents/<name>`             | `GET /units/subagent/<name>`            |
| `GET /api/skillsets/search?q=...`       | `GET /search?q=...&state=published`     |
| `POST /api/resolve` (with version+deps) | `POST /resolve` (with just `{ unit }`)  |
| `POST /api/publish/tag`                 | `POST /publish` (with `{ unit }`)       |
| (none)                                  | `POST /submit` (with `{ unit, files }`) |

## Download Strategy

Since the archive endpoint doesn't exist yet, download has two options:

1. Call the archive endpoint anyway (matching the client spec) — will fail until server implements it
2. Use `/units/<type>/<name>/files` to list files, then fetch each individually

Option 1 is better for now — the client spec expects it, and the server spec plans it. The current download also fails (404 on packument endpoints), so there's no regression.

## Key Type Changes

- `Packument` type → `UnitDetail` type (server's unit response)
- `resolveForPublish` + `requestTag` → single `publishToRegistrar` calling `POST /publish`
- `searchUnits` returns unified results instead of merging 3 endpoints
- New `submitToRegistrar` function needed
- `resolveUnit` returns unit detail (no tarballUrl — that's a separate archive endpoint)
