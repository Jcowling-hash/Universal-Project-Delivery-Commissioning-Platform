// Shared matcher for the generic-terms check (CLI scanner and ESLint rule).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Splits camelCase, PascalCase, snake_case, kebab-case and punctuation into lowercase words. */
export function normalise(text) {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .toLowerCase();
}

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function loadConfig() {
  const base = JSON.parse(readFileSync(join(here, "terms.json"), "utf8"));
  const terms = new Set(base.terms);
  const localPath = join(here, "terms.local.json");
  if (existsSync(localPath)) {
    for (const t of JSON.parse(readFileSync(localPath, "utf8")).terms ?? []) terms.add(t);
  }
  for (const t of (process.env.GENERIC_TERMS_EXTRA ?? "").split(",")) {
    if (t.trim()) terms.add(t.trim());
  }
  return { ...base, terms: [...terms] };
}

/** Builds a function returning the denied terms found in a piece of text. */
export function createMatcher(terms) {
  const patterns = terms.map((term) => {
    const words = normalise(term).trim().split(" ").filter(Boolean).map(escape);
    return { term, re: new RegExp(`(?:^| )${words.join(" ")}(?:s|es)?(?: |$)`) };
  });
  return (text) => {
    const norm = ` ${normalise(text)} `;
    return patterns.filter(({ re }) => re.test(norm)).map(({ term }) => term);
  };
}

/** Lines carrying this marker are skipped. Use sparingly and explain why on the same line. */
export const ALLOW_MARKER = "generic-terms-allow";
