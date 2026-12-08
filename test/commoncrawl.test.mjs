import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createCommonCrawlClient} from '../commoncrawl.mjs';

const input={host:'example.org',collection_id:'CC-MAIN-2026-47',limit:2,
  acknowledge_common_crawl_terms:true};
const row=(url,timestamp='20261201010203',status='200',mime='text/html')=>({url,timestamp,status,mime});
const response=(rows,type='text/plain')=>({status:200,type,body:Buffer.from(rows.map(JSON.stringify).join('\n'))});
const client=bytes=>createCommonCrawlClient({bytes,interval:0,now:()=>new Date('2026-12-08T00:00:00.000Z')});

test('queries only the selected host and collection and returns attributed metadata, not content',async()=>{
  let calls=0;
  const result=await client(async(url,{signal,accept,userAgent,readNotFound})=>{
    calls++;
    assert.equal(url.origin,'https://index.commoncrawl.org');
    assert.equal(url.pathname,'/CC-MAIN-2026-47-index');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      url:'example.org',matchType:'host',filter:'~url:(?i)^https?://example\\.org(?::(?:80|443))?(?:[/?#]|$)',output:'json',fl:'url,timestamp,status,mime',limit:'3',
    });
    assert.ok(signal instanceof AbortSignal);
    assert.equal(readNotFound,true);
    assert.match(accept,/application\/json/);
    assert.match(userAgent,/research-hub-mcp/);
    return response([
      row('https://example.org/a'),row('https://example.org/b','20261202030405',404),
      row('https://example.org/c'),
    ]);
  }).discover(input);
  assert.equal(calls,1);
  assert.equal(result.status,'partial');
  assert.equal(result.provider,'common_crawl');
  assert.equal(result.collection_id,input.collection_id);
  assert.equal(result.source_url.startsWith('https://index.commoncrawl.org/CC-MAIN-2026-47-index?'),true);
  assert.equal(result.retrieved_at,'2026-12-08T00:00:00.000Z');
  assert.equal(result.returned_count,2);
  assert.equal(result.records_received,3);
  assert.equal(result.truncated,true);
  assert.equal(result.skipped_count,1);
  assert.deepEqual(result.omitted_records,[{
    source:'common_crawl',source_url:result.source_url,host:'example.org',collection_id:input.collection_id,
    record_index:3,capture_timestamp:'20261201010203',reason:'result_limit',url_omitted:true,
  }]);
  assert.deepEqual(result.items,[
    {url:'https://example.org/a',capture_timestamp:'20261201010203',http_status:200,mime_type:'text/html'},
    {url:'https://example.org/b',capture_timestamp:'20261202030405',http_status:404,mime_type:'text/html'},
  ]);
  assert.equal(JSON.stringify(result).includes('<html'),false);
  assert.match(result.rights_notice,/AI-related indemnity/);
});

test('requires explicit terms acknowledgement and validates the fixed host and dataset before network access',async()=>{
  let calls=0;
  const discover=client(async()=>{calls++;return response([]);}).discover;
  for(const invalid of [
    {...input,acknowledge_common_crawl_terms:false},
    {...input,host:'example.org.evil/path'},
    {...input,host:'127.0.0.1'},
    {...input,host:'example.org:443'},
    {...input,collection_id:'https://example.org/index'},
    {...input,limit:11},
  ]) await assert.rejects(discover(invalid),{kind:'invalid_input'});
  assert.equal(calls,0);
});

test('rejects malformed upstream content and preserves provenance for omitted candidate URLs',async()=>{
  const malformedClient=client(async()=>({status:200,type:'text/html',body:Buffer.from('<html>')}));
  await assert.rejects(malformedClient.discover(input),{kind:'invalid_upstream_response'});
  const result=await client(async()=>response([
    row('https://other.example/a'),
    row('https://example.org/a?access_token=fixture'),
    row('https://example.org/private?unknown=private-tracker'),
    row('https://example.org/bare?'),
    row('https://user:secret@example.org/a'),
    row('HTTPS://Example.org/valid#section','20261201010203',200,'text/html'),
  ])).discover(input);
  assert.equal(result.status,'partial');
  assert.equal(result.skipped_count,5);
  assert.equal(result.returned_count,1);
  assert.deepEqual(result.items[0],{
    url:'HTTPS://Example.org/valid#section',capture_timestamp:'20261201010203',http_status:200,mime_type:'text/html',
  });
  assert.deepEqual(result.omitted_records.map(({record_index,capture_timestamp,reason,url_omitted})=>
    ({record_index,capture_timestamp,reason,url_omitted})),[
      {record_index:1,capture_timestamp:'20261201010203',reason:'outside_selected_host',url_omitted:true},
      {record_index:2,capture_timestamp:'20261201010203',reason:'query_string_present',url_omitted:true},
      {record_index:3,capture_timestamp:'20261201010203',reason:'query_string_present',url_omitted:true},
      {record_index:4,capture_timestamp:'20261201010203',reason:'query_string_present',url_omitted:true},
      {record_index:5,capture_timestamp:'20261201010203',reason:'url_credentials',url_omitted:true},
    ]);
  assert.deepEqual(result.omitted_records[1],{
    source:'common_crawl',source_url:result.source_url,host:'example.org',collection_id:input.collection_id,
    record_index:2,capture_timestamp:'20261201010203',reason:'query_string_present',url_omitted:true,
  });
  const omitted=JSON.stringify(result.omitted_records);
  assert.equal(omitted.includes('access_token'),false);
  assert.equal(omitted.includes('private-tracker'),false);
  assert.equal(omitted.includes('bare?'),false);
});

test('reports only an empty selected host and collection when the index returns no rows',async()=>{
  const result=await client(async()=>({status:200,type:'application/json',body:Buffer.alloc(0)})).discover(input);
  assert.equal(result.status,'empty');
  assert.deepEqual(result.items,[]);
  assert.equal(result.truncated,false);
  assert.equal(result.skipped_count,0);
});

test('does not silently accept malformed JSON-lines or an API redirect',async()=>{
  const invalidLines=await client(async()=>({status:200,type:'text/plain',body:Buffer.from('{bad json')})).discover(input);
  assert.equal(invalidLines.status,'partial');
  assert.equal(invalidLines.skipped_count,1);
  assert.deepEqual(invalidLines.omitted_records,[{
    source:'common_crawl',source_url:invalidLines.source_url,host:'example.org',collection_id:input.collection_id,
    record_index:1,capture_timestamp:null,reason:'invalid_json_line',url_omitted:true,
  }]);
  const redirected=client(async()=>({status:302,location:'https://example.org/',body:Buffer.alloc(0),type:'text/plain'}));
  await assert.rejects(redirected.discover(input),{kind:'invalid_upstream_response'});
});

test('accepts historical collection shapes and distinguishes no captures from unknown collections',async()=>{
  const empty=await client(async url=>{
    assert.equal(url.pathname,'/CC-MAIN-2009-2010-index');
    return {status:404,type:'application/json',body:Buffer.from('{"message":"No Captures found for: example.org"}')};
  }).discover({...input,collection_id:'CC-MAIN-2009-2010'});
  assert.equal(empty.status,'empty');
  assert.equal(empty.records_received,0);
  await assert.rejects(client(async url=>{
    assert.equal(url.pathname,'/CC-MAIN-2012-index');
    return {status:404,type:'text/plain',body:Buffer.from('Collection not found')};
  }).discover({...input,collection_id:'CC-MAIN-2012'}),{kind:'not_found',upstreamStatus:404});
});
