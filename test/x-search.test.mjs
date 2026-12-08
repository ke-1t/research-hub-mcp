import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { getXRecentSearchPage } from '../network.mjs';
import { searchXRecentPostLinks } from '../x-search.mjs';

const token='fixture-app-bearer';
const query='from:Example "round trip"&next_token=ignored';
const input={query};

test('returns post IDs and links from one fixed search page while omitting text and withheld posts',async()=>{
  let calls=0;
  const result=await searchXRecentPostLinks(input,{token,getPage:async(endpoint,credential)=>{
    calls++;
    assert.equal(endpoint.origin,'https://api.x.com');
    assert.equal(endpoint.pathname,'/2/tweets/search/recent');
    assert.deepEqual(Object.fromEntries(endpoint.searchParams),{query,max_results:'10','tweet.fields':'withheld'});
    assert.equal(credential,token);
    return {meta:{result_count:2,next_token:'ignored'},data:[
      {id:'1234567890123456789',text:'upstream text',article:{title:'upstream title'}},
      {id:'2234567890123456789',withheld:{country_codes:['JP']}},
    ]};
  }});
  assert.equal(calls,1);
  assert.deepEqual(result.posts,[{id:'1234567890123456789',source_url:'https://x.com/i/web/status/1234567890123456789'}]);
  assert.equal(result.coverage,'one_recent_page');
  assert.equal(result.returned,1);
  assert.doesNotMatch(JSON.stringify(result),/fixture-app-bearer|upstream text|upstream title|next_token/);
});

test('rejects unconfigured or invalid input before transport',async()=>{
  const getPage=async()=>assert.fail('No request expected');
  await assert.rejects(searchXRecentPostLinks(input,{token:'',getPage}),{kind:'not_configured'});
  await assert.rejects(searchXRecentPostLinks(input,{token:'a\nb',getPage}),{kind:'invalid_configuration'});
  await assert.rejects(searchXRecentPostLinks({query:'a\nb'},{token,getPage}),{kind:'invalid_input'});
});

test('distinguishes empty pages from malformed results and upstream errors',async()=>{
  const read=page=>searchXRecentPostLinks(input,{token,getPage:async()=>page});
  assert.equal((await read({meta:{result_count:0}})).status,'empty');
  await assert.rejects(read({meta:{result_count:1}}),{kind:'invalid_upstream_response'});
  await assert.rejects(read({meta:{result_count:1},data:[{id:123}]}),{kind:'invalid_upstream_response'});
  await assert.rejects(read({meta:{result_count:2},data:[{id:'123'},{id:'123'}]}),{kind:'invalid_upstream_response'});
  await assert.rejects(read({errors:[{detail:'not for tool output'}]}),error=>
    error.kind==='upstream_error'&&!error.message.includes('not for tool output'));
});

test('credentialed transport rejects another destination and unsafe Node debug configuration',async()=>{
  await assert.rejects(getXRecentSearchPage(new URL('https://example.org/2/tweets/search/recent'),token),{kind:'unsafe_url'});
  const moduleUrl=new URL('../network.mjs',import.meta.url).href;
  const script=[`import { getXRecentSearchPage } from ${JSON.stringify(moduleUrl)};`,
    "try { await getXRecentSearchPage(new URL('https://api.x.com/2/tweets/search/recent'),'fixture-app-bearer'); } catch(error) { process.stdout.write(error.kind); }",
  ].join('\n');
  for(const variable of ['NODE_DEBUG','NODE_DEBUG_NATIVE']){
    const child=spawnSync(process.execPath,['--input-type=module','-e',script],{
      encoding:'utf8',env:{...process.env,[variable]:'http'},
    });
    assert.equal(child.status,0);
    assert.equal(child.stdout,'unsafe_configuration');
    assert.doesNotMatch(child.stderr,/fixture-app-bearer/);
  }
});

test('keeps verified links with an explicit partial status when other results have provider errors',async()=>{
  const getPage=async()=>({meta:{result_count:1},data:[{id:'123'}],errors:[{detail:'omit upstream text'}]});
  const result=await searchXRecentPostLinks(input,{token,getPage});
  assert.equal(result.status,'partial');
  assert.deepEqual(result.posts,[{id:'123',source_url:'https://x.com/i/web/status/123'}]);
  assert.doesNotMatch(JSON.stringify(result),/omit upstream text/);
});
