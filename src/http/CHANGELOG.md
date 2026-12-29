# Change Log

## 12.0.1

### Patch Changes

- Fix WebSocket decorators (`@OnConnection`, `@OnMessage`, `@Subscribe`) not firing.

  - `@heliosjs/http`: `WebSocketServer.registerControllers` now receives controller **instances** instead of classes, so the `websocket` metadata compiled by `@Controller` is present and handlers are registered.
  - `@heliosjs/core`: `@Subscribe` topics are now read via `CONTROLLER_GET_WS_TOPICS` instead of the incorrect `CONTROLLER_GET_WS_HANDLERS('topics')`, so topic subscriptions work.
  - `@heliosjs/core`: fixed `CONTROLLER_GET_WS_TOPICS` return type from `unknown[]` to `WsHandlerMeta[]`.

- Updated dependencies
  - @heliosjs/core@5.0.2

## 12.0.0

### Major Changes

- Harden request processing and transport boundaries across all packages. This release adds fail-closed CORS validation, safer error serialization, security headers, request and message limits, trusted-proxy and canonical-host handling, static-file traversal protection, WebSocket/SSE authentication and backpressure controls, safer multipart and DTO validation, CSRF protection, and hardened AWS, Azure, and gRPC adapters.

  Security headers now also cover direct `res.json()`/`res.send()`/`res.stream()` writes, static files, SSE streams, and early request-parsing errors. WebSocket handshakes inherit the global CORS policy (falling back to same-origin), and SSE `authenticate` applies to controller-created connections. `sse.createConnection()` is async and must be awaited.

### Patch Changes

- Updated dependencies
  - @heliosjs/core@5.0.0

## 11.0.4

### Patch Changes

- 6d4c604: `Plugin`'s dispatch logic (register/run hooks/run lifecycle methods) is now built on `@heliosjs/core`'s new shared `PluginDispatch`, shared with `@heliosjs/aws`/`@heliosjs/azure`, instead of an independently-maintained copy. Internal refactor — `Plugin`'s public shape and behavior are unchanged.

  Also added a package.json `exports` map restricting the public surface to the package root, matching `@heliosjs/core`'s existing shape — closes a deep-import path (`@heliosjs/http/dist/...`) that was never intentionally supported.

- Updated dependencies [6d4c604]
- Updated dependencies [4dedaeb]
  - @heliosjs/core@4.0.7

## 11.0.3

### Patch Changes

- 25a8ebe: Fix an unhandled promise rejection in `Plugin.usePlugin()`: `plugin.onInit?.(this)` discarded the returned promise, so an async `onInit` that rejected produced an unhandled rejection instead of a logged error. `usePlugin` now attaches a `.catch` that logs through the global logger, matching the fix already applied to `@heliosjs/azure`'s `Plugin`.
- Updated dependencies [8fc2b27]
- Updated dependencies [e64f9d7]
  - @heliosjs/core@4.0.4

## 11.0.2

### Patch Changes

- 417fee1: Fix two bugs that together made `@Server({ graphql: {...} })` break the
  entire application, not just GraphQL:

  - The GraphQL route was registered as a global middleware that never called
    `next()`, for any path. Since it ran last in the global-middleware chain,
    every non-GraphQL request (every REST route) silently stalled once GraphQL
    was configured — confirmed live: a working `GET /api/ping` route started
    returning an empty body as soon as `graphql` was added to `@Server`.
  - Separately, Helios always drains the request body itself before any
    middleware runs. For an actual GraphQL POST (the standard transport),
    `graphql-yoga` was then handed an already-consumed stream and could never
    read the operation body, independent of the bug above.

  The GraphQL middleware now calls `next()` on non-matching paths, and body
  collection is skipped for requests addressed to the configured GraphQL path
  so `graphql-yoga` can read them itself.

- 417fee1: Fix `app.listen()` (and `@Server({ port: 0 })`/`{ host: '' }`) silently
  falling back to port `3000`/`'localhost'` instead of honoring an explicit
  `0` or `''`. `port || this.config.port || 3000` treats `0` as falsy, so the
  standard Node idiom for "let the OS pick an ephemeral port" — commonly used
  in tests to avoid port collisions — was never actually applied. Switched to
  `??` so only a missing value falls through to the default.
- Updated dependencies [417fee1]
- Updated dependencies [417fee1]
- Updated dependencies [417fee1]
- Updated dependencies [417fee1]
  - @heliosjs/core@4.0.3

## 11.0.1

### Patch Changes

- 9ba9f48: Fix GraphQL requests 404'ing whenever `graphql.pubSub` wasn't configured.
  `setupGraphQL` registered the yoga HTTP handler via `this.use(...)` nested
  inside `if (this.config.graphql.pubSub)`, so a plain query/mutation API with
  no subscriptions never got its `/graphql` route wired up at all. Only the
  `useServer` WebSocket subscription wiring actually needs `pubSub` — the HTTP
  handler is now registered unconditionally.
- 9ba9f48: Fix `staticMiddleware`'s default `dotfiles: 'ignore'` behaving like `'allow'`
  — only `dotfiles === 'deny'` was ever checked, so dotfiles (`.env`,
  `.git/config`, etc.) placed under a static root were served like any other
  file unless an app explicitly opted into `deny`. `'ignore'` now does what its
  name says: the request falls through as if the file didn't exist.
- Updated dependencies [9ba9f48]
- Updated dependencies [9ba9f48]
  - @heliosjs/core@4.0.2

## 11.0.0

### Major Changes

- 7579f24: `graphql-yoga` and `type-graphql` move from regular `dependencies` to optional
  `peerDependencies`, alongside `graphql-ws` which is newly declared there.

  All three were already loaded lazily via dynamic `import()` only when
  `config.graphql` is set, so nothing changes for consumers who don't use the
  GraphQL feature. Consumers who do enable it now need to install
  `graphql-yoga`, `type-graphql`, and `graphql-ws` themselves — `graphql-ws`
  was never actually declared as a dependency of this package (it only worked
  inside this monorepo by accident, hoisted from the workspace root); a
  standalone install of `@heliosjs/http` with GraphQL enabled would throw
  `Cannot find module 'graphql-ws/use/ws'` at runtime.

  This matches the peer-optional pattern `@heliosjs/core` already uses for its
  own optional validators (`ajv`, `class-validator`, `joi`).

### Patch Changes

- 7543b73: Fix `Helios.collectControllers` never discovering nested controllers declared
  via `@Controller({ controllers: [Child] })`. It read sub-controllers from a
  standalone `CONTROLLERS` metadata key that nothing in the codebase ever
  writes to — `@Controller` actually stores nested controllers alongside its
  other config, read via `reflectControllerMeta` (the same helper core itself
  uses). The practical effect: SSE handlers (`@OnSSE`) declared on a nested
  child controller were never registered, since `SSEServer.registerControllers`
  is fed from this same flat list. Route dispatch itself was unaffected — the
  core request pipeline builds its own nested `children` independently.
- 7543b73: Fix `sendResponse`'s error path never actually marking the response `500`
  when the final `response.end()` write throws (e.g. a destroyed socket).
  `Response.end()` sets its own `headersSent` flag `true` before attempting
  the write (so a concurrent call short-circuits), so by the time `.end()`
  throws, `response.headersSent` already reads `true` — the `if
(!response.headersSent)` guard around `response.status = 500` could never
  pass. It now checks the raw transport's own `headersSent` flag instead,
  which only becomes true once bytes actually went out.
- 7543b73: Fix `@Server({ sanitizers: [...] })` being silently ignored. `resolveConfig`
  read global sanitizers from `Reflect.getMetadata(SANITIZE, ...)`, a metadata
  key nothing in this codebase ever writes to — the `@Sanitize` decorator uses
  a different mechanism entirely — so the documented `ServerConfig.sanitizers`
  option had no effect regardless of what was passed. It now reads directly
  from the resolved config object, like `cors` and `controllers` already do.
- Updated dependencies [7543b73]
  - @heliosjs/core@4.0.1

## 10.0.9

### Patch Changes

- Widen the `@heliosjs/core` peer dependency range to `>=3.2.11 <5.0.0` so it accepts `@heliosjs/core@4.0.0` — the previous `^3.2.11` range rejected it, which would have made `npm install` fail with an unresolvable peer dependency conflict for anyone installing this package alongside the new core major.

## 10.0.8

### Patch Changes

- 61b4c76: Bug-fix and cleanup pass across the request pipeline (see `.planning/audit-fixes-2026-09.md`
  for the full list). Some of these are user-visible behavior changes, not just internal fixes:

  - `res.stream()` now actually pipes a readable instead of `JSON.stringify`-ing it; `res.buffer()`
    and Buffer response bodies are no longer corrupted (Lambda responses are base64-encoded when
    the body is binary).
  - Lambda: responses now emit `response.cookies` (previously echoed the request's cookies).
  - Malformed JSON request bodies now reply `400` instead of passing the raw string through to the
    handler.
  - `HEAD` requests now fall back to the matching `GET` handler (body suppressed) instead of 404ing
    when no explicit `@Head` route exists.
  - New `trustProxy` option (`http` default `false`, `aws` default `true`): `X-Forwarded-*` headers
    are only trusted when explicitly enabled — previously always trusted, which let a client spoof
    its IP into rate-limit/fingerprint keys.
  - `@Headers`/`@Cookies`/`@Files` accept a DTO for validation; header lookups (including CORS) are
    case-insensitive.
  - Route-array middlewares (`@Use([a, b])`) now run in declared order (previously reversed).
  - Multipart text fields keep their original string type instead of being blanket `JSON.parse`d.
  - `MemoryStore` (rate limiting) is now bounded (default 10k entries, drop-oldest) instead of
    growing unboundedly under a large/hostile key space.

  Plus perf work (single request pipeline, O(n²)→O(n) param resolution, shared MIME table) and
  dead-code removal with no behavior change.

- 461d686: Hot-path perf pass (~5-7% throughput on the routing benchmark — see
  `.planning/codebase/BENCHMARK-AUDIT-PHASE2.md`) plus two small additions,
  both covered by the new comparative benchmark suites (middleware/validation/
  serialization — see `.planning/codebase/BENCHMARK-SUITE-PLAN.md`):

  - **New**: `request.signal` (`AbortSignal`, HTTP only — `undefined` on
    Lambda/`@heliosjs/aws`, which has no live connection to abort on). Aborts
    if the client disconnects before a response was sent; pass it straight
    into `fetch()` or most DB drivers to stop wasted work once nobody's
    listening for the result. Lazy — nothing is allocated or listened to
    unless a handler actually reads it.
  - **New**: a route with an inline regex param (`:id(pattern)`) now gets a
    one-time warning at registration (not per-request) if the pattern looks
    like it risks catastrophic backtracking (ReDoS) — a heuristic nudge, not
    a hard block. `looksReDoSRisky` is exported from `@heliosjs/core/utils`
    if you want to run the same check yourself.
  - **Behavior change, `@heliosjs/http` only**: `Request.requestId` is no
    longer a `crypto.randomUUID()` — it's now a fast per-process counter
    (`<random-tag>-<n>`). Still unique per request and fine for log
    correlation, but no longer parses as a UUID. Calling this out explicitly
    since it's the one change here that could break something depending on
    the old format; `@heliosjs/aws` (Lambda) is untouched.
  - Perf, no behavior change: `execute()` skips its own pre-handler pass
    entirely for routes with no guards/pipes/sanitizers/middlewares/rate
    limits (previously walked four empty arrays every request); a handler's
    return value is only `await`-ed when it's actually a promise; `Req`'s
    per-request state `Map` is now allocated lazily instead of on every
    request; `Helios.sendResponse` no longer sets `Content-Type` a second
    time with the value it's already set to.

- 61b4c76: Pre-production audit fixes:

  - **`@heliosjs/aws`**: dropped the `aws-lambda` runtime dependency (a CLI deploy tool that pulls
    in AWS SDK v2 and a vulnerable transitive `uuid`) — all imports from `'aws-lambda'` in this
    package are type-only, so the correct dependency is `@types/aws-lambda`, which now replaces it.
    No code change; smaller install, one less vulnerable dependency.
  - **`@heliosjs/http`**: `graphql-yoga` is now a declared dependency. The GraphQL integration
    already did `import('graphql-yoga')` at runtime, but the package was never listed — enabling
    GraphQL crashed with a module-not-found error on a clean install.
  - **`@heliosjs/grpc`**: declares `@heliosjs/core` as a peer dependency (it already imports
    `Logger` and shared types from it at runtime).
  - **`@heliosjs/http`**: `Helios.listen()` now closes the server on `SIGTERM`/`SIGINT`, draining
    in-flight requests via the existing `close()` instead of the process being killed mid-request
    on a container/orchestrator shutdown.
  - **`@heliosjs/http`**: a request body over `bodyLimit` no longer resets the TCP connection —
    the client now gets a proper `413` JSON response (`Connection: close` to avoid reusing a socket
    with an undrained body) instead of `ECONNRESET`.
  - **`@heliosjs/core`**: a thrown non-`Error` value with no `@Catch` handler is now logged instead
    of being silently dropped.

  Also bumped the `ws` and `protobufjs` transitive versions (via `resolutions`) to clear a high and
  a critical advisory; removed a stray, git-tracked `package-lock.json` that didn't match this
  yarn-only workspace and was making `npm audit` report already-fixed versions as vulnerable.

- Updated dependencies [61b4c76]
- Updated dependencies [461d686]
- Updated dependencies [61b4c76]
  - @heliosjs/core@3.2.11

## 10.0.7

### Patch Changes

- documentation
- Updated dependencies
  - @heliosjs/core@3.2.10

## 10.0.6

### Patch Changes

- 1a53ea5: Performance optimizations closing ~20% of the gap to Fastify:

  - **Compiled route regex**: Pre-compile route regex patterns at startup (`compileRouteRegex`), stored as `route.compiledRegex` for fast matching in `matchRoutes()`
  - **Pre-partitioned middleware**: Build `CompiledMiddleware` (guards, pipes, middlewares, interceptors, error handlers, CORS, rate limits) once at startup instead of filtering per-request
  - **Lazy body parsing**: Skip `collectRawBody()` for GET/HEAD/OPTIONS requests that don't need it
  - **Single URL allocation**: Pass pre-allocated `requestUrl` into `Request` constructor to avoid repeated `new URL()` calls
  - **Pre-compiled param extractor**: Build regex-based param extractor once per route at startup, stored as `route.compiledParamExtractor`

  Results: Helios ~80.5k req/s (was ~72.9k, +10.5%), now at ~78% of Fastify's throughput (was ~72%). All 1349 tests passing.

- Updated dependencies [1a53ea5]
  - @heliosjs/core@3.2.9

## 10.0.5

### Patch Changes

- documentation
- Updated dependencies
  - @heliosjs/core@3.2.8

## 10.0.4

### Patch Changes

- bug fixes
- Updated dependencies
  - @heliosjs/core@3.2.7

## 10.0.3

### Patch Changes

- bug fixes + test coverage
- Updated dependencies
  - @heliosjs/core@3.2.6

## 10.0.2

### Patch Changes

- cors fixes
- Updated dependencies
  - @heliosjs/core@3.2.2

## 10.0.0

### Minor Changes

- added http query method support

### Patch Changes

- Updated dependencies
  - @heliosjs/core@3.2.0

## 10.0.0

### Patch Changes

- Updated dependencies
  - @heliosjs/core@4.0.0

## 9.0.15

### Patch Changes

- rate limit
- Updated dependencies
  - @heliosjs/core@3.1.16

## 9.0.14

### Patch Changes

- fingerprint
- Updated dependencies
  - @heliosjs/core@3.1.15

## 9.0.13

### Patch Changes

- roles guard
- Updated dependencies
  - @heliosjs/core@3.1.14

## 9.0.12

### Patch Changes

- Stabilyzed dependency
- Improve source-code documentation quality and stabilize dependency management across the monorepo.

  - add comprehensive JSDoc for primary runtime usage methods (HTTP, Lambda, gRPC, WebSocket, SSE)
  - standardize and pin dependency versions for deterministic installs
  - align changesets publishing behavior for public npm packages

- Updated dependencies
- Updated dependencies
  - @heliosjs/core@3.1.13

## 9.0.11

### Patch Changes

- version fixes
- Updated dependencies
  - @heliosjs/core@3.1.12

## 9.0.10

### Patch Changes

- removed console
- Updated dependencies
  - @heliosjs/core@3.1.11

## 9.0.9

### Patch Changes

- fixed error handling
- Updated dependencies
  - @heliosjs/core@3.1.10

## 9.0.8

### Patch Changes

- route fix
- Updated dependencies
  - @heliosjs/core@3.1.9

## 9.0.7

### Patch Changes

- fixed pipe type
- Updated dependencies
  - @heliosjs/core@3.1.8

## 9.0.6

### Patch Changes

- Refactored controller prototype
- Updated dependencies
  - @heliosjs/core@3.1.7

## 9.0.5

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@3.1.6

## 9.0.4

### Patch Changes

- chore
- Updated dependencies
  - @heliosjs/core@3.1.4

## 9.0.3

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@3.1.3

## 9.0.2

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@3.1.2

## 9.0.3

### Patch Changes

- guard
- Updated dependencies
  - @heliosjs/core@3.1.3

## 9.0.2

### Patch Changes

- guard
- Updated dependencies
  - @heliosjs/core@3.1.2

## 9.0.1

### Patch Changes

- feat(guard): added types
- Updated dependencies
  - @heliosjs/core@3.1.1

## 9.0.0

### Minor Changes

- middlewares order

### Patch Changes

- Updated dependencies
  - @heliosjs/core@3.1.0

## 8.0.0

### Major Changes

- restructured dependencies

### Patch Changes

- Updated dependencies
  - @heliosjs/core@3.0.0

## 7.0.10

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.10

## 7.0.9

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.9

## 7.0.8

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.8

## 7.0.7

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.7

## 7.0.6

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.6

## 7.0.5

### Patch Changes

- fic(parser)
- Updated dependencies
  - @heliosjs/core@2.4.5

## 7.0.4

### Patch Changes

- body parser
- Updated dependencies
  - @heliosjs/core@2.4.4

## 7.0.3

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.3

## 7.0.2

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.2

## 7.0.1

### Patch Changes

- fix
- Updated dependencies
  - @heliosjs/core@2.4.1

## 7.0.0

### Minor Changes

- hashes

### Patch Changes

- Updated dependencies
  - @heliosjs/core@2.4.0

## 6.0.0

### Minor Changes

- 3a3127e: added grpc

### Patch Changes

- 3a3127e: chore
- Updated dependencies [3a3127e]
- Updated dependencies [3a3127e]
  - @heliosjs/core@2.3.0

## 5.0.0

### Minor Changes

- 6716ef1: added grpc

### Patch Changes

- bump
- 6716ef1: chore
- Updated dependencies
- Updated dependencies [6716ef1]
- Updated dependencies [6716ef1]
  - @heliosjs/core@2.2.0

## 4.0.5

### Patch Changes

- chore

## 4.0.4

### Patch Changes

- chore
- Updated dependencies
  - @heliosjs/core@2.1.4

## 4.0.3

### Patch Changes

- type fixes
- Updated dependencies
  - @heliosjs/core@2.1.3

## 4.0.2

### Patch Changes

- chore
- Updated dependencies
  - @heliosjs/core@2.1.2

## 4.0.1

### Patch Changes

- 38a9d8a: fix
- Updated dependencies [38a9d8a]
  - @heliosjs/core@2.1.1

## 4.0.0

### Minor Changes

- refactored controllers

### Patch Changes

- Updated dependencies
  - @heliosjs/core@2.1.0

## 3.0.0

### Major Changes

- meta

### Patch Changes

- 266a867: fixes
- Updated dependencies
- Updated dependencies [266a867]
  - @heliosjs/core@2.0.0

## 2.0.1

### Patch Changes

- a0ee0fc: http fixes
- Updated dependencies [a0ee0fc]
  - @heliosjs/core@1.4.1

## 2.0.0

### Minor Changes

- 73d74d9: routing

### Patch Changes

- Updated dependencies [73d74d9]
- Updated dependencies [daf13f1]
  - @heliosjs/core@1.4.0

## 1.3.5

### Patch Changes

- b396669: test
- Updated dependencies [b396669]
  - @heliosjs/core@1.3.5

## 1.3.4

### Patch Changes

- c103eb9: fixes
- Updated dependencies [d0a4da9]
- Updated dependencies [c103eb9]
  - @heliosjs/core@1.3.4

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## 1.3.1 (2026-03-29)

**Note:** Version bump only for package @heliosjs/http

## 1.0.14 (2026-03-29)

**Note:** Version bump only for package @heliosjs/http

## 1.0.9 (2026-03-29)

**Note:** Version bump only for package @heliosjs/http
