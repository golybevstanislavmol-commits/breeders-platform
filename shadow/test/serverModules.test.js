'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');
const ts = require('typescript');

test('Все серверные модули Shadow входят в строгую проверку TypeScript', () => {
  const root = resolve(__dirname, '..');
  const { fileNames, options, errors } = ts.parseJsonConfigFileContent(
    require('../tsconfig.json'), ts.sys, root
  );
  assert.deepEqual(errors, []);
  assert.equal(options.strict, true);
  assert.equal(options.erasableSyntaxOnly, true);
  assert.equal(options.noEmit, true);
  const checked = new Set(fileNames.map(file => resolve(file)));
  const excluded = new Set(['ui', 'test', 'dist', 'node_modules']);
  function check(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !(dir === root && excluded.has(entry.name))) check(path);
      } else if (/\.[cm]?[jt]s$/.test(entry.name)) {
        assert.match(path, /\.[cm]?ts$/);
        assert.ok(checked.has(path), path + ' отсутствует в tsconfig.json');
      }
    }
  }
  check(root);
});
