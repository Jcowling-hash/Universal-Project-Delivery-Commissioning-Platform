# ADR 0002: Enforcing a business-neutral core

Status: Proposed (2026-12-07)

## Context

The rule "no business-specific terms in core code, schemas, APIs or default templates" erodes quietly if nothing checks it. The repository is public, so the list of a real business's names and prefixes cannot be committed either.

## Decision

A denylist check runs in CI and fails the build.

* `tools/generic-terms/terms.json` (committed) lists common industry, discipline and equipment terms that belong in configuration packs, not in core.
* Business names, tag prefixes and other private terms go in `tools/generic-terms/terms.local.json` (gitignored) for local runs and in the `GENERIC_TERMS_EXTRA` repository secret (comma-separated) for CI.
* Matching is case-insensitive and word-based after splitting camelCase, PascalCase, snake_case and kebab-case, with simple plurals. `assetType` does not match `set`; `listChillerUnits` style identifiers do match their listed term.
* Two entry points share one matcher:
  * `pnpm run lint:terms` scans file paths and every line of `.ts/.tsx/.js/.json/.yaml/.sql/.md/.html/.css` under `packages/` and `apps/`. This is the CI gate and covers SQL schemas and default templates.
  * ESLint rule `generic-terms/no-business-terms` gives the same feedback in editors for identifiers, strings, template literals, JSX text and comments.
* Escape hatch: a line containing `generic-terms-allow` with a reason is skipped. Reviewers should treat each use as a design question.

Synthetic demo data and real configuration packs live outside `packages/` and `apps/`. Real packs and reference documents never enter this repository while it is public.

## Consequences

* A denylist can only catch terms someone thought of. Code review remains the main control; the check stops regressions on known terms.
* Some words are deliberately absent because they collide with ordinary software vocabulary (for example terms also used for data pipelines or event firing). Add terms when they are unambiguous.
