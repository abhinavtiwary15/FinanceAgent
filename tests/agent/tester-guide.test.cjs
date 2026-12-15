const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('tester guide commands and repository references exist', () => {
  const root = path.resolve(__dirname, '../..');
  const filename = path.join(root, 'docs/tester-guide.md');
  const guide = fs.readFileSync(filename, 'utf8');
  const { scripts } = require('../../package.json');

  const commands = [...guide.matchAll(/\bnpm(?:\.cmd)?\s+run\s+([\w:-]+)/g)].map(match => match[1]);
  for (const required of ['try:demo', 'try:office']) assert.ok(commands.includes(required), required);
  for (const command of commands) assert.ok(Object.hasOwn(scripts, command), 'Unknown npm script: ' + command);

  const links = [...guide.matchAll(/\[[^\]\n]+\]\(([^)\s]+)\)/g)].map(match => match[1]);
  const repositoryLinks = links.filter(link => !/^(?:[a-z]+:|#)/i.test(link));
  assert.ok(repositoryLinks.length >= 2, 'Guide should link to its checklist and fixtures');
  const inlineFiles = [...guide.matchAll(/(^|[\s"'`])((?:(?:\.\.?\/)?(?:scripts|docs|pipeline|desktop|tests|agents|src)\/[\w./-]+|package(?:-lock)?\.json))(?=$|[\s"'`,;)])/gm)]
    .map(match => match[2]).filter(file => !repositoryLinks.includes(file));
  for (const [base, files] of [[path.dirname(filename), repositoryLinks], [root, inlineFiles]]) {
    for (const file of files) {
      const resolved = path.resolve(base, file.split('#')[0]);
      assert.ok(!path.relative(root, resolved).startsWith('..') && fs.existsSync(resolved), 'Missing repository path: ' + file);
    }
  }
});

