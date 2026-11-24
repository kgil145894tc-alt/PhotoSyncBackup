const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRequire } = require('node:module');

test('the patched UUID dependency still creates valid unique Xcode project identifiers', () => {
  const xcode = require('xcode');
  const project = xcode.project('fixture.pbxproj');
  project.hash = { project: { objects: {} } };
  const ids = Array.from({ length: 100 }, () => project.generateUuid());
  assert(ids.every((id) => /^[A-F0-9]{24}$/.test(id)));
  assert.equal(new Set(ids).size, ids.length);
});

test('the patched UUID dependency rejects undersized v5 output buffers', () => {
  const requireFromXcode = createRequire(require.resolve('xcode'));
  const { v5 } = requireFromXcode('uuid');
  assert.throws(() => v5('fixture', v5.DNS, new Uint8Array(8), 4), RangeError);
});
