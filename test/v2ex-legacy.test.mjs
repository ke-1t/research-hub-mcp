import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listV2exTopics, readV2exLegacyTopic, searchV2exRecentTopics } from '../v2ex-legacy.mjs';
import { ReaderError } from '../network.mjs';

const topic={id:42,title:'Synthetic Test',content:'Fixture body',replies:2,created:100,member:{username:'fixture'}};

test('V2EX hot and recent scope is one public response',async()=>{
  const listed=await listV2exTopics({feed:'hot',limit:1},async url=>{
    assert.equal(url.href,'https://www.v2ex.com/api/topics/hot.json');
    return [topic,{...topic,id:43}];
  });
  assert.equal(listed.source_url,'https://www.v2ex.com/api/topics/hot.json');
  assert.equal(listed.results[0].source_url,'https://www.v2ex.com/t/42');
  assert.equal(listed.truncated,true);
  const matched=await searchV2exRecentTopics({query:'FIXTURE',limit:1},async url=>{
    assert.equal(url.href,'https://www.v2ex.com/api/topics/latest.json');
    return [topic,{...topic,id:43,content:'Unmatched'}];
  });
  assert.equal(matched.observed_topic_count,2);
  assert.equal(matched.match_count,1);
  assert.deepEqual(matched.results[0].matched_in,['body']);
});

test('V2EX preserves an identity-verified topic and observed flat reply coverage',async()=>{
  const fetch=async url=>url.pathname.endsWith('/topics/show.json') ? [topic] : [{id:100,topic_id:42,content:'Synthetic reply'}];
  const result=await readV2exLegacyTopic({topic:'https://v2ex.com/t/42'},fetch);
  assert.equal(result.comments[0].parent_id,'42');
  assert.equal(result.comments[0].source_id,'100');
  assert.equal(result.truncated,true);
  const limited=await readV2exLegacyTopic({topic:'42'},async url=>{
    if (url.pathname.includes('/topics/')) return [topic];
    throw new ReaderError('rate_limited','fixture',429);
  });
  assert.equal(limited.item.source_id,'42');
  assert.equal(limited.status,'partial');
  assert.deepEqual(limited.comments_error,{kind:'rate_limited',upstream_status:429});
  await assert.rejects(readV2exLegacyTopic({topic:'42'},async()=>[{...topic,id:43}]),{kind:'invalid_upstream_response'});
});

test('V2EX reports a denied or failed request without inventing empty results',async()=>{
  await assert.rejects(readV2exLegacyTopic({topic:'https://example.org/t/42'},async()=>assert.fail()),{kind:'invalid_input'});
  await assert.rejects(listV2exTopics({},async()=>{throw new ReaderError('upstream_denied','fixture',403);}),
    {kind:'upstream_denied',upstreamStatus:403});
  await assert.rejects(searchV2exRecentTopics({query:'x'},async()=>({})),{kind:'invalid_upstream_response'});
});
