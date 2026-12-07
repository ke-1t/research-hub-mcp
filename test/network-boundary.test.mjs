import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeJsonResponse, getBytes, publicUrl } from '../network.mjs';

test('transport rejects unsafe destinations and URL credentials before DNS or socket work', async () => {
  const signal = AbortSignal.abort(new Error('synthetic cancellation'));
  for (const value of [
    'https://user:secret@example.org/feed',
    'http://example.org/feed',
    'https://localhost/feed',
    'https://127.0.0.1/feed',
    'https://[::1]/feed',
    'https://example.org:8443/feed',
    'https://example.org/feed?api_key=fixture',
  ]) {
    await assert.rejects(getBytes(new URL(value), { signal }), { kind: 'unsafe_url' }, value);
  }
});

test('keeps user-selected URL restrictions separate from the official oEmbed route', async () => {
  const endpoint = 'https://www.youtube.com/oembed';
  assert.throws(() => publicUrl(endpoint), { kind: 'unsafe_url' });
  const signal = AbortSignal.abort(new DOMException('Deadline reached', 'TimeoutError'));
  await assert.rejects(getBytes(new URL(endpoint), { signal }), { kind: 'timeout' });
});

test('preserves a valid publisher URL after Unicode path encoding', async () => {
  const value = `https://example.org/${'文'.repeat(250)}`;
  const parsed = publicUrl(value);
  assert.ok(parsed.href.length > 2048);
  assert.throws(() => publicUrl(parsed.href), { kind: 'unsafe_url' });
  const signal = AbortSignal.abort(new DOMException('Deadline reached', 'TimeoutError'));
  await assert.rejects(getBytes(parsed, { signal }), { kind: 'timeout' });
});

test('accepts UTF-8 JSON with a complete JSON media type', () => {
  const bytes = Buffer.from('{"title":"研究"}');
  for (const type of ['application/json', 'Application/Json; charset=utf-8', 'application/vnd.example+json']) {
    assert.deepEqual(decodeJsonResponse(bytes,type), { title: '研究' });
  }
  assert.throws(() => decodeJsonResponse(bytes,'application/json-seq'), { kind: 'invalid_upstream_response' });
  assert.throws(() => decodeJsonResponse(bytes,'application/vnd.example+json.other'), { kind: 'invalid_upstream_response' });
});

test('rejects malformed UTF-8 instead of emitting a replacement character', () => {
  const bytes = Buffer.concat([Buffer.from('{"title":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  assert.throws(() => decodeJsonResponse(bytes,'application/json'), { kind: 'invalid_upstream_response' });
});
