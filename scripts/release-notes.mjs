#!/usr/bin/env node
// Print the CHANGELOG.md section of one version, for its GitHub release.
// Usage: node scripts/release-notes.mjs 1.2.3
import { readFileSync } from 'node:fs';

const version = process.argv[2];
if (!version) {
  console.error('Usage: release-notes.mjs <version>');
  process.exit(2);
}
const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split('\n');
const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
if (start < 0) {
  console.error(`CHANGELOG.md has no section for ${version}`);
  process.exit(1);
}
if (/unreleased/i.test(lines[start])) {
  console.error(`CHANGELOG.md still marks ${version} as unreleased; give it the release date`);
  process.exit(1);
}
let end = lines.findIndex((line, index) => index > start && (line.startsWith('## ') || /^\[[^\]]+\]: /.test(line)));
if (end < 0) {
  end = lines.length;
}
const notes = lines.slice(start + 1, end).join('\n').trim();
if (!notes) {
  console.error(`The CHANGELOG.md section for ${version} is empty`);
  process.exit(1);
}
console.log(notes);
