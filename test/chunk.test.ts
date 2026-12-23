import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkText, MAX_OUTBOUND_CHUNK_CHARS } from '../src/bridge/chunk.ts';

test('chunkText keeps short text as a single chunk', () => {
  assert.deepEqual(chunkText('你好'), ['你好']);
  assert.deepEqual(chunkText(''), []);
});

test('chunkText splits long text at ~2000 chars without loss or duplication', () => {
  const text = Array.from({ length: 4500 }, (_, index) => String(index % 10)).join('');
  const chunks = chunkText(text);
  assert.equal(MAX_OUTBOUND_CHUNK_CHARS, 2000);
  assert.deepEqual(chunks.map((chunk) => chunk.length), [2000, 2000, 500]);
  assert.equal(chunks.join(''), text);
});

test('chunkText does not split a surrogate pair across chunks', () => {
  const text = `${'a'.repeat(1999)}😀${'b'.repeat(10)}`;
  const chunks = chunkText(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every((chunk) => chunk.length <= 2000));
  assert.equal(chunks[0].length, 1999);
});
