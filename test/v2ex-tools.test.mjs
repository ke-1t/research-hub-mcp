import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {getBytes, isAllowedV2exBearerTarget, ReaderError} from '../network.mjs';
import {readV2exNodeTopics} from '../v2ex.mjs';

const token='fixture-v2ex-token';
const envelope=result=>({success:true,result});
const topic=(id,title,extra={})=>({
  id,title,content:'Fixture body',replies:2,created:1_700_000_000,
  member:{username:'fixture-author'},node:{name:'python'},...extra,
});

test('reads one documented V2EX API v2 node page with a fixed URL and bounded output',async()=>{
  const calls=[];
  const result=await readV2exNodeTopics({node_name:'Python',page:2,limit:1},{
    token,
    fetchJson:async(url,options)=>{
      calls.push({url,options});
      return envelope([topic(42,'Fixture topic'),topic(43,'Omitted topic')]);
    },
  });

  assert.equal(calls.length,1);
  assert.equal(calls[0].url.href,'https://www.v2ex.com/api/v2/nodes/python/topics?p=2');
  assert.equal(calls[0].options.bearerToken,token);
  assert.equal(calls[0].options.accept,'application/json');
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(typeof calls[0].options.mapBadRequest,'function');
  assert.equal(result.status,'partial');
  assert.equal(result.coverage,'one_node_page');
  assert.equal(result.page,2);
  assert.equal(result.source_url,'https://www.v2ex.com/go/python');
  assert.equal(result.api_source_url,'https://www.v2ex.com/api/v2/nodes/python/topics?p=2');
  assert.equal(result.candidates_returned,2);
  assert.equal(result.results_returned,1);
  assert.equal(result.omitted_count,1);
  assert.deepEqual(result.results[0],{
    id:'42',title:'Fixture topic',content:'Fixture body',content_truncated:false,reply_count:2,
    created_at:'2023-11-14T22:13:20.000Z',author:'fixture-author',
    source_url:'https://www.v2ex.com/t/42',
  });
  assert.equal(JSON.stringify(result).includes(token),false);
});

test('reports only the observed node page and retains valid entries when rows are malformed',async()=>{
  const result=await readV2exNodeTopics({node_name:'python',page:1,limit:5},{
    token,
    fetchJson:async()=>envelope([
      topic(42,'Valid topic'),
      {...topic(43,'Wrong node'),node:{name:'other'}},
      {id:44,title:'Missing body is permitted'},
    ]),
  });
  assert.equal(result.status,'partial');
  assert.equal(result.coverage,'one_node_page');
  assert.equal(result.candidates_returned,3);
  assert.equal(result.invalid_count,1);
  assert.equal(result.results_returned,2);
  assert.equal(result.results[1].content,null);
  assert.equal(result.results[1].reply_count,null);
  assert.equal(result.results[1].author,null);
  assert.equal(result.results[1].created_at,null);
});

test('clips topic text and marks the page partial when content is truncated',async()=>{
  const result=await readV2exNodeTopics({node_name:'python',limit:2},{
    token,
    fetchJson:async()=>envelope([topic(42,'Long topic',{content:'x'.repeat(6001)})]),
  });
  assert.equal(result.status,'partial');
  assert.equal(result.results[0].content.length,6000);
  assert.equal(result.results[0].content_truncated,true);
});

test('rejects missing or malformed PATs and invalid node/page arguments before transport',async()=>{
  let calls=0;
  const fetchJson=async()=>{calls++;return envelope([]);};
  await assert.rejects(readV2exNodeTopics({node_name:'python'},{token:null,fetchJson}),
    {kind:'not_configured'});
  await assert.rejects(readV2exNodeTopics({node_name:'python'},{token:'bad\r\nheader',fetchJson}),
    {kind:'invalid_configuration'});

  for(const node_name of ['', '../python', 'python/topics', 'node?x=1', 'a'.repeat(65)]){
    await assert.rejects(readV2exNodeTopics({node_name},{token,fetchJson}),{kind:'invalid_input'});
  }
  for(const page of [0,1001,1.5,Number.MAX_SAFE_INTEGER+1]){
    await assert.rejects(readV2exNodeTopics({node_name:'python',page},{token,fetchJson}),{kind:'invalid_input'});
  }
  for(const limit of [0,11,1.5]){
    await assert.rejects(readV2exNodeTopics({node_name:'python',limit},{token,fetchJson}),{kind:'invalid_input'});
  }
  assert.equal(calls,0);
});

test('maps V2EX authorization denial and expired-token responses without exposing provider text',async()=>{
  await assert.rejects(readV2exNodeTopics({node_name:'python'},{token,fetchJson:async()=>{
    throw new ReaderError('upstream_denied','raw upstream detail',403);
  }}),error=>{
    assert.equal(error.kind,'upstream_denied');
    assert.equal(error.upstreamStatus,403);
    assert.match(error.message,/V2EX denied/);
    assert.equal(error.message.includes('raw upstream detail'),false);
    assert.equal(error.message.includes(token),false);
    return true;
  });

  await assert.rejects(readV2exNodeTopics({node_name:'python'},{token,fetchJson:async(_url,options)=>{
    throw options.mapBadRequest({success:false,message:'Token expired'});
  }}),error=>{
    assert.equal(error.kind,'upstream_denied');
    assert.equal(error.upstreamStatus,400);
    assert.match(error.message,/expired/);
    assert.equal(error.message.includes(token),false);
    return true;
  });
});

test('does not turn unsuccessful envelopes into empty pages',async()=>{
  await assert.rejects(readV2exNodeTopics({node_name:'python'},{token,fetchJson:async()=>({
    success:false,message:'provider detail should not escape',
  })}),error=>{
    assert.equal(error.kind,'upstream_error');
    assert.equal(error.message.includes('provider detail'),false);
    return true;
  });
  await assert.rejects(readV2exNodeTopics({node_name:'python'},{token,fetchJson:async()=>({success:true,result:{topics:[]}})}),
    {kind:'invalid_upstream_response'});
});

test('Bearer transport accepts only the exact documented node-topic page route',async()=>{
  const allowed=new URL('https://www.v2ex.com/api/v2/nodes/python/topics?p=2');
  assert.equal(isAllowedV2exBearerTarget(allowed),true);
  for(const value of [
    'http://www.v2ex.com/api/v2/nodes/python/topics?p=2',
    'https://example.org/api/v2/nodes/python/topics?p=2',
    'https://www.v2ex.com:8443/api/v2/nodes/python/topics?p=2',
    'https://user@www.v2ex.com/api/v2/nodes/python/topics?p=2',
    'https://www.v2ex.com/api/v2/nodes/python/topics',
    'https://www.v2ex.com/api/v2/nodes/python/topics?p=2&p=3',
    'https://www.v2ex.com/api/v2/nodes/python/topics?p=0',
    'https://www.v2ex.com/api/v2/nodes/python/topics?p=1001',
    'https://www.v2ex.com/api/v2/topics/42',
    'https://www.v2ex.com/api/v2/topics/42/replies?p=1',
    'https://www.v2ex.com/api/v2/nodes/python?token=fixture',
    'https://www.v2ex.com/api/v2/nodes/python/topics/extra?p=2',
  ]){
    assert.equal(isAllowedV2exBearerTarget(new URL(value)),false,value);
  }
  await assert.rejects(getBytes(new URL('https://www.v2ex.com/api/v2/topics/42'),{bearerToken:token}),
    {kind:'unsafe_url'});
});

test('authenticated requests stop before DNS when Node HTTP header logging is enabled',()=>{
  const script=[
    "import {getBytes} from './network.mjs';",
    "try { await getBytes(new URL('https://www.v2ex.com/api/v2/nodes/python/topics?p=1'),{bearerToken:process.env.RESEARCH_HUB_OSS_V2EX_TOKEN}); }",
    "catch(error) { process.stdout.write(error.kind); }",
  ].join(' ');
  for(const debug of [{NODE_DEBUG:'http'},{NODE_DEBUG:'https'},{NODE_DEBUG_NATIVE:'http'}]){
    const child=spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:fileURLToPath(new URL('..',import.meta.url)),
      encoding:'utf8',
      timeout:5000,
      env:{PATH:process.env.PATH??'',...debug,RESEARCH_HUB_OSS_V2EX_TOKEN:token},
    });
    assert.equal(child.status,0,child.error?.message??child.stderr);
    assert.equal(child.stdout,'invalid_configuration');
    assert.equal(child.stderr,'');
    assert.equal(child.stderr.includes(token),false);
  }
});
