import assert from 'node:assert/strict';
import test from 'node:test';
import { assertReadyPublicationResult } from '../../src/utils/readyPublication.ts';

test('published update requires a returned article row', () => {
  assert.doesNotThrow(() => assertReadyPublicationResult({ data: [{ id: 'article-1' }], error: null }));
  assert.throws(() => assertReadyPublicationResult({ data: [], error: null }), /已不在待发布状态/);
});

test('database failure remains visible to the caller', () => {
  assert.throws(() => assertReadyPublicationResult({ data: null, error: { message: 'connection timeout' } }), /connection timeout/);
});
