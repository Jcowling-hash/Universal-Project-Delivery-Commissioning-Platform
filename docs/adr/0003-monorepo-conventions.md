# ADR 0003: Monorepo and tooling conventions

Status: Proposed (2026-12-07)

## Decision

* **pnpm workspaces**: `packages/*`, `packages/modules/*`, `apps/*`. Package names are `@platform/<dir>`; modules are `@platform/module-<name>`.
* **TypeScript pinned to ~6.0**. TypeScript 7 is out, but typescript-eslint 8 supports `<6.1`. Revisit when typescript-eslint supports 7.
* **ESM everywhere**, `module`/`moduleResolution` `NodeNext` for Node packages, `Bundler` for the web app. Relative imports use `.js` extensions.
* **Source-first workspace imports**: each package exports a `development` condition pointing at `src/index.ts`. Typecheck and Vitest resolve that condition, so no build is needed to test across packages. `tsconfig.build.json` clears it and emits `dist/`, which Node uses at runtime.
* **Per-package scripts**: `build`, `typecheck`, `test`. Root scripts fan out with `pnpm -r`. `pnpm run ci` runs what CI runs.
* **NestJS DI** uses explicit `@Inject(token)` so tests do not depend on emitted decorator metadata.
* **Ownership of root files**: root config (package.json, workspace, tsconfig base, ESLint, CI) changes go through one place to avoid parallel edits colliding.

## Consequences

* Package `exports` must be kept in step with `src/index.ts` and `dist/index.js`.
* Adding a package means copying an existing package's `package.json` and `tsconfig*.json`.
