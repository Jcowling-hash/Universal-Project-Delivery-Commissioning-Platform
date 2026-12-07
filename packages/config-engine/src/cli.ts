#!/usr/bin/env node
import { formatIssue } from './issues.js';
import { loadPackFromDirectory } from './loader.js';

async function main(argv: string[]): Promise<number> {
  const [command, ...dirs] = argv;
  if (command !== 'validate' || dirs.length === 0) {
    process.stderr.write('Usage: config-pack validate <pack-dir> [<pack-dir> ...]\n');
    return 2;
  }
  let failed = false;
  for (const dir of dirs) {
    const result = await loadPackFromDirectory(dir);
    for (const issue of result.issues) process.stdout.write(`${formatIssue(issue)}\n`);
    if (result.pack) {
      const counts = Object.entries(result.pack.toJSON().definitions)
        .map(([kind, defs]) => `${defs.length} ${kind}`)
        .join(', ');
      process.stdout.write(`OK ${result.pack.ref} sha256:${result.pack.checksum} (${counts})\n`);
    } else {
      failed = true;
      process.stdout.write(`FAILED ${dir}\n`);
    }
  }
  return failed ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
  },
);
