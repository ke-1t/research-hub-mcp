import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchBlueskyRss } from '../community.mjs';
import { ReaderError } from '../network.mjs';

test('SkySearch limits keyword discovery to one RSS feed and retains only canonical post links',async()=>{
  const feed='<rss version="2.0"><channel><title>Fixture</title>'+
    '<item><link>https://bsky.app/profile/did:plc:example/post/fixture</link><description>synthetic article body</description></item>'+
    '<item><link>https://other.example/profile/x/post/invalid</link></item></channel></rss>';
  const result=await searchBlueskyRss({query:'at proto'},async url=>{
    assert.equal(url.href,'https://bskysearch.com/rss?q=at+proto');
    return {status:200,body:Buffer.from(feed),type:'application/rss+xml'};
  });
  assert.equal(result.status,'partial');
  assert.equal(result.omitted_count,1);
  assert.equal(result.provider,'SkySearch RSS');
  assert.deepEqual(result.results,[{source_id:'at://did:plc:example/app.bsky.feed.post/fixture',
    source_url:'https://bsky.app/profile/did:plc:example/post/fixture',published_at:null}]);
});

test('SkySearch reports redirected, denied and throttled requests instead of an empty result',async()=>{
  const args={query:'fixture'};
  await assert.rejects(searchBlueskyRss(args,async()=>({status:302,location:'https://other.example'})),
    {kind:'invalid_upstream_response'});
  for (const [status,kind] of [[403,'upstream_denied'],[429,'rate_limited']]) {
    await assert.rejects(searchBlueskyRss(args,async()=>{throw new ReaderError(kind,'fixture',status);}),
      {kind,upstreamStatus:status});
  }
});
