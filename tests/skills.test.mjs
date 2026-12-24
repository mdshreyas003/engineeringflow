// The skills call each other by name and link to files next to them. These checks catch a name or a link that leads nowhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills');
const skills = readdirSync(root).filter((s) => existsSync(join(root, s, 'SKILL.md')));
const read = (...path) => readFileSync(join(root, ...path), 'utf8').replace(/\r\n/g, '\n');
const userOnly = new Set(skills.filter((s) => /^disable-model-invocation: true$/m.test(read(s, 'SKILL.md'))));

for (const skill of skills) {
  test(`skill ${skill}`, () => {
    assert.match(read(skill, 'SKILL.md'), new RegExp(`^---\\nname: ${skill}\\ndescription: .`), 'name matches the folder');
    for (const file of readdirSync(join(root, skill)).filter((f) => f.endsWith('.md'))) {
      const text = read(skill, file);
      for (const [, name] of text.matchAll(/engineeringflow:([a-z-]+)/g)) assert.ok(skills.includes(name), `${file} names ${name}`);
      for (const [, name] of text.matchAll(/(?<!\/)engineeringflow:([a-z-]+)/g)) {
        assert.ok(!userOnly.has(name), `${file} hands over to ${name}, which only the developer can start`);
      }
      for (const [, link] of text.replace(/```[\s\S]*?```/g, '').matchAll(/\]\((?!https?:|#)([\w./-]+\.(?:md|sh|mjs))(?:#[\w-]+)?\)/g)) {
        assert.ok(existsSync(join(root, skill, link)), `${file} links to ${link}`);
      }
    }
  });
}
