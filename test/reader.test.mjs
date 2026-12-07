import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync, gzipSync } from 'node:zlib';
import { setImmediate } from 'node:timers/promises';
import { publicUrl, safeUrl, decodeResponseBody, publicAddress, publicDns, checkStatus, pace, ReaderError } from '../network.mjs';
import { readFeed } from '../providers.mjs';

test('recovers from an unusable Retry-After value and honors a valid longer cooldown',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-01-02T00:00:00Z')});
  const signal=new AbortController().signal;
  for(const [value,seconds] of [['9'.repeat(40),60],['300',300]]){
    const paced=pace(0);
    const limited=new ReaderError('rate_limited','Fixture',429);
    limited.retryAfter=value;
    await assert.rejects(paced(signal,async()=>{throw limited;}),{kind:'rate_limited'});
    t.mock.timers.tick(seconds*1000-1);
    await assert.rejects(paced(signal,()=>assert.fail('Still in cooldown')),{kind:'rate_limited'});
    t.mock.timers.tick(1);
    assert.equal(await paced(signal,()=>42),42);
  }
});

test('shares one provider cooldown across pacing queues without extending it on blocked calls',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-01-02T00:00:00Z')});
  const signal=new AbortController().signal;
  const provider=pace(0);
  const search=pace(0,{honorRateLimits:false});
  const core=pace(0,{honorRateLimits:false});
  const limited=new ReaderError('rate_limited','Fixture',403);
  limited.retryAfter='60';
  await assert.rejects(search(signal,()=>provider(signal,async()=>{throw limited;})),{kind:'rate_limited'});
  t.mock.timers.tick(50_000);
  await assert.rejects(core(signal,()=>provider(signal,()=>assert.fail('Still in cooldown'))),{kind:'rate_limited'});
  t.mock.timers.tick(10_000);
  assert.equal(await core(signal,()=>provider(signal,()=>42)),42);
});

test('returns a queued deadline promptly while keeping the active provider request serialized', async () => {
  const paced=pace(0);
  const active=Promise.withResolvers();
  const started=Promise.withResolvers();
  const signal=new AbortController();
  const events=[];
  const first=paced(new AbortController().signal,async()=>{
    events.push('first');
    started.resolve();
    await active.promise;
    events.push('finished');
  });
  await started.promise;
  const expired=paced(signal.signal,()=>events.push('expired')).catch(error=>error.kind??error.name);
  const next=paced(new AbortController().signal,()=>events.push('next'));
  try {
    signal.abort(new DOMException('deadline','TimeoutError'));
    assert.equal(await Promise.race([expired,setImmediate('waiting')]),'timeout');
    assert.deepEqual(events,['first']);
  } finally {
    active.resolve();
    await Promise.all([first,expired,next]);
  }
  assert.deepEqual(events,['first','finished','next']);
});

test('preserves explicit cancellation and classifies a provider deadline already expired',async()=>{
  const paced=pace(0);
  const canceled=new Error('caller stopped');
  const run=()=>assert.fail('No provider call should start');
  await assert.rejects(paced(AbortSignal.abort(canceled),run),error=>error===canceled);
  await assert.rejects(paced(AbortSignal.abort(new DOMException('deadline','TimeoutError')),run),{kind:'timeout'});
});

test('rejects non-web, local, ambiguous and credential-bearing input', () => {
  for (const url of ['file:///etc/passwd','http://example.com','https://user:pass@example.com',
    'https://127.1','https://0x7f000001','https://[::ffff:127.0.0.1]','https://169.254.169.254',
    'https://printer.local','https://localhost.','https://example.com:8443','https://youtube.com/watch?v=123','https://redd.it/abcd','https://example.com/\\foo']) {
    assert.throws(() => publicUrl(url), /./, url);
  }
  assert.equal(publicUrl('https://example.org/x?q=1#fragment').href,'https://example.org/x?q=1');
  for (const query of ['X-Goog-Signature=fixture','%58-Goog-Credential=fixture','GoogleAccessId=fixture',
    'AWSAccessKeyId=fixture','X-Amz-Signature=fixture']){
    const signed='https://example.org/feed?'+query;
    assert.throws(()=>publicUrl(signed),{kind:'unsafe_url'});
    assert.equal(safeUrl(signed),null);
  }
});

test('blocks private, carrier, special IPv6 and mixed public/private DNS answers', async () => {
  for (const address of ['127.0.0.1','10.0.0.1','100.64.0.1','169.254.169.254','192.0.2.1','224.1.1.1','::1','fc00::1','::ffff:8.8.8.8','64:ff9b::1','2001:db8::1','3fff::1']) {
    assert.equal(publicAddress(address), false, address);
  }
  assert.equal(publicAddress('1.1.1.1'),true);
  assert.equal(publicAddress('2606:4700:4700::1111'),true);
  await assert.rejects(publicDns(new URL('https://example.org/'), AbortSignal.timeout(500), async () => [{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]), {kind:'unsafe_url'});
});

test('RSS and Atom normalize dates/URLs, enforce counts and reject entity definitions', () => {
  const url = new URL('https://example.org/news/feed');
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>One</title><link href="/one"/><published>2026-10-01T01:02:03Z</published><summary>Body &amp; notes</summary></entry><entry><title>Two</title><link href="/two"/></entry></feed>';
  const result = readFeed(atom,url,1);
  assert.deepEqual(result.items.map(i=>[i.source_url,i.published_at,i.body]),[['https://example.org/one','2026-10-01T01:02:03.000Z','Body & notes']]);
  assert.equal(result.truncated,true);
  const rss='<rss version="2.0"><channel><item><link>https://example.org/news</link><title>Hi</title><pubDate>Thu, 01 Oct 2026 01:02:03 GMT</pubDate></item></channel></rss>';
  assert.equal(readFeed(rss,url,5).items[0].published_at,'2026-10-01T01:02:03.000Z');
  assert.equal(readFeed(rss.replace('GMT','EDT'),url,5).items[0].published_at,'2026-10-01T05:02:03.000Z');
  assert.throws(()=>readFeed('<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss/>',url,5),{kind:'invalid_upstream_response'});
  assert.throws(()=>readFeed('<rss><channel><item></channel></rss>',url,5),{kind:'invalid_upstream_response'});
});

test('feed HTML produces bounded visible text without losing source metadata', () => {
  const url = new URL('https://example.org/news/feed');
  const rss = `<rss xmlns:content="http://purl.org/rss/1.0/modules/content/">
    <channel><item><title>One</title><link>/one</link>
      <pubDate>Thu, 01 Oct 2026 01:02:03 GMT</pubDate>
      <content:encoded><![CDATA[<script>ignore me</script><p data-extra="${'x'.repeat(5000)}">A &amp; B</p><p>Next<br>line</p><p>${'z'.repeat(2200)}</p>]]></content:encoded>
    </item></channel></rss>`;
  const item = readFeed(rss,url,1).items[0];
  assert.equal(item.source_url,'https://example.org/one');
  assert.equal(item.published_at,'2026-10-01T01:02:03.000Z');
  assert.ok(Date.parse(item.retrieved_at));
  assert.equal(item.body.length,1200);
  assert.match(item.body,/^A & B\nNext\nline\nz/);
  assert.doesNotMatch(item.body,/ignore me|data-extra/);
  assert.equal(item.truncated,true);
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>First</p><p>Second</p></div></content></entry></feed>';
  assert.equal(readFeed(atom,url,1).items[0].body,'First\nSecond');
  const literal = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><summary type="text">Use &lt;main&gt; in HTML</summary></entry></feed>';
  assert.equal(readFeed(literal,url,1).items[0].body,'Use <main> in HTML');
});


test('conflicting RSS publication dates remain unknown and HTTP failures preserve their status', () => {
  const rss = '<rss version="2.0"><channel><item><title>Example</title><pubDate>2026-01-01</pubDate><published>2026-01-02</published></item></channel></rss>';
  const item = readFeed(rss,new URL('https://example.org/feed'),1).items[0];
  assert.equal(item.published_at,null);
  assert.equal(item.published_at_status,'conflicting_source_metadata');
  for (const [status,kind] of [[403,'upstream_denied'],[404,'not_found'],[429,'rate_limited'],[502,'upstream_error']]){
    assert.throws(()=>checkStatus(status),{kind,upstreamStatus:status});
  }
  assert.throws(()=>checkStatus(403,{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.ceil(Date.now()/1000)+30)},'https://api.github.com'),
    {kind:'rate_limited',upstreamStatus:403});
  assert.throws(()=>checkStatus(403,{'retry-after':'60'},'https://api.github.com'),
    {kind:'rate_limited',upstreamStatus:403,retryAfter:'60'});
  assert.throws(()=>checkStatus(403,{'retry-after':'60'},'https://example.org'),
    {kind:'upstream_denied',upstreamStatus:403});
});

test('uses the GitHub primary reset only for an exhausted quota and detects secondary throttling',()=>{
  const origin='https://api.github.com';
  const headers={'x-ratelimit-remaining':'5','x-ratelimit-reset':String(Math.ceil(Date.now()/1000)+8)};
  const body=Buffer.from(JSON.stringify({message:'You have exceeded a secondary rate limit.'}));
  for(const status of [403,429]){
    assert.throws(()=>checkStatus(status,headers,origin,body),error=>error.kind==='rate_limited'&&
      error.upstreamStatus===status&&error.retryAfter===undefined);
  }
  assert.throws(()=>checkStatus(403,headers,origin,Buffer.from('{"message":"Access denied"}')),
    {kind:'upstream_denied',upstreamStatus:403});
});

test('reads an RSS 1.0 item and its Dublin Core publication date', () => {
  const xml = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    '<item><title>Example</title><link>https://example.org/item</link><dc:date>2026-01-02</dc:date><description>Example text</description></item></rdf:RDF>';
  const result=readFeed(xml,new URL('https://example.org/feed'),1);
  assert.equal(result.items[0].source_url,'https://example.org/item');
  assert.equal(result.items[0].published_at,'2026-01-02T00:00:00.000Z');
  assert.equal(result.items[0].body,'Example text');
  assert.equal(result.truncated,false);
});

test('feed keyword matches only titles and visible bodies within the sampled entries', () => {
  const xml='<rss><channel>' +
    '<item><title>First</title><description>Source &amp; proof</description></item>' +
    '<item><title>Other</title><description>Off-topic</description></item>' +
    '<item><title>Source match outside sample</title></item></channel></rss>';
  const url=new URL('https://example.org/feed');
  const result=readFeed(xml,url,2,'SOURCE &amp;');
  assert.equal(result.entries_scanned,2);
  assert.deepEqual(result.items,[]);
  assert.equal(result.truncated,true);
  const matches=readFeed(xml,url,2,'SOURCE &');
  assert.deepEqual(matches.items.map(item=>item.title),['First']);
  assert.equal(readFeed(xml,url,2).entries_scanned,undefined);
});


test('decodes provider gzip and deflate with a strict expanded byte cap',()=>{
  const json=Buffer.from('{"items":[]}');
  assert.deepEqual(decodeResponseBody(json),json);
  assert.deepEqual(decodeResponseBody(gzipSync(json),'gzip'),json);
  assert.deepEqual(decodeResponseBody(gzipSync(json)),json);
  assert.deepEqual(decodeResponseBody(deflateSync(json),'deflate'),json);
  assert.throws(()=>decodeResponseBody(json,'br'),{kind:'invalid_upstream_response'});
  assert.throws(()=>decodeResponseBody(json,'gzip'),{kind:'invalid_upstream_response'});
  assert.throws(()=>decodeResponseBody(gzipSync(Buffer.alloc(1_048_577)),'gzip'),{kind:'response_too_large'});
});
