#!/usr/bin/env node
// Fails when business, industry or equipment terms appear in core code, schemas, APIs or templates.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { ALLOW_MARKER, createMatcher, loadConfig } from "./matcher.mjs";

const root = resolve(process.argv[2] ?? ".");
const config = loadConfig();
const match = createMatcher(config.terms);
const ignore = new Set(config.ignoreDirs);
const exts = new Set(config.extensions);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!ignore.has(name)) yield* walk(full);
    } else if (exts.has(extname(name))) {
      yield full;
    }
  }
}

const findings = [];
for (const scope of config.scope) {
  let files;
  try {
    files = [...walk(join(root, scope))];
  } catch {
    continue;
  }
  for (const file of files) {
    const rel = relative(root, file);
    const pathHits = match(rel);
    if (pathHits.length) findings.push(`${rel}: path contains ${pathHits.join(", ")}`);
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (line.includes(ALLOW_MARKER)) return;
        const hits = match(line);
        if (hits.length) findings.push(`${rel}:${i + 1}: ${hits.join(", ")}`);
      });
  }
}

if (findings.length) {
  console.error(`generic-terms: ${findings.length} business-specific term(s) found. Move them into a configuration pack.\n`);
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}
console.log(`generic-terms: clean (${config.terms.length} terms checked in ${config.scope.join(", ")})`);
