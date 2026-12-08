import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {readV2exNode, readV2exNodeTopics, readV2exTopic} from '../v2ex.mjs';
import {getBytes, ReaderError} from '../network.mjs';

const token='fixture-v2ex-token';
const envelope=result=>({success:true,result});
const node={id:12,name:'python',title:'Python',title_alternative:'Python language',topics:123,stars:45};
const topic=(id,title,content='Fixture content')=>({
 id,title,content,replies:3,created:1_700_000_000,
 member:{username:'fixture-author'},node:{name:'python'},
});

test('reads one exact V2EX node through the official API v2 path',async()=>{
 const result=await readV2exNode({node_name:'Python'},{token,fetchJson:async(url,options)=>{
  assert.equal(url.href,'https://www.v2ex.com/api/v2/nodes/python');
  assert.equal(options.bearerToken,token);
  assert.equal(url.search,'');
  return envelope(node);
 }});
 assert.equal(result.status,'ok');
 assert.equal(result.source_url,'https://www.v2ex.com/go/python');
 assert.deepEqual(result.node,{id:'12',name:'python',title:'Python',title_alternative:'Python language',
  topic_count:123,stars:45,source_url:'https://www.v2ex.com/go/python'});
 assert.equal(JSON.stringify(result).includes(token),false);
});

test('reads one node-topic page and applies literal search only within that page',async()=>{
 const calls=[];
 const result=await readV2exNodeTopics({node_name:'Python',page:2,limit:1,query:'ALPHA'},{token,fetchJson:async(url,options)=>{
  calls.push({url,options});
  return envelope([topic(42,'Alpha systems'),topic(43,'Other','alpha is in the body')]);
 }});
 assert.equal(calls.length,1);
 assert.equal(calls[0].url.href,'https://www.v2ex.com/api/v2/nodes/python/topics?p=2');
 assert.equal(calls[0].options.bearerToken,token);
 assert.equal(result.status,'partial');
 assert.equal(result.query_scope,'one provider page');
 assert.equal(result.candidates_returned,2);
 assert.equal(result.matches_found,2);
 assert.equal(result.results_returned,1);
 assert.equal(result.omitted_count,1);
 assert.equal(result.results[0].source_url,'https://www.v2ex.com/t/42');
});

test('reads a topic and one bounded replies page while preserving source attribution',async()=>{
 const calls=[];
 const result=await readV2exTopic({topic_id:'42',replies_page:3,reply_limit:1},{token,fetchJson:async(url,options)=>{
  calls.push({url,options});
  return calls.length===1?envelope(topic(42,'Fixture topic')):envelope([
   {id:101,content:'First reply',created:1_700_000_001,member:{username:'reply-author'}},
   {id:102,content:'Second reply',created:1_700_000_002,member:{username:'other-author'}},
  ]);
 }});
 assert.equal(calls.length,2);
 assert.equal(calls[0].url.href,'https://www.v2ex.com/api/v2/topics/42');
 assert.equal(calls[1].url.href,'https://www.v2ex.com/api/v2/topics/42/replies?p=3');
 assert.ok(calls.every(call=>call.options.bearerToken===token));
 assert.equal(result.status,'ok');
 assert.equal(result.topic.source_url,'https://www.v2ex.com/t/42');
 assert.equal(result.replies.truncated,true);
 assert.deepEqual(result.replies.items.map(item=>[item.id,item.author,item.content]),[['101','reply-author','First reply']]);
 assert.equal(JSON.stringify(result).includes(token),false);
});

test('keeps a valid topic when its optional replies request fails',async()=>{
 let calls=0;
 const result=await readV2exTopic({topic_id:'42',replies_page:1},{token,fetchJson:async()=>{
  if(++calls===1)return envelope(topic(42,'Fixture topic'));
  throw new ReaderError('rate_limited','ignored provider detail',429);
 }});
 assert.equal(result.status,'partial');
 assert.equal(result.topic.title,'Fixture topic');
 assert.equal(result.replies.status,'error');
 assert.equal(result.replies.error.kind,'rate_limited');
 assert.equal(result.replies.error.upstream_status,429);
 assert.equal(JSON.stringify(result).includes('ignored provider detail'),false);
});

test('rejects missing credentials and invalid identifiers before requesting V2EX',async()=>{
 let calls=0;
 const fetchJson=async()=>{calls++;return envelope(node);};
 await assert.rejects(readV2exNode({node_name:'python'},{token:null,fetchJson}),{kind:'not_configured'});
 for(const value of ['','../member','a/b','node?token=x']){
  await assert.rejects(readV2exNode({node_name:value},{token,fetchJson}),{kind:'invalid_input'});
 }
 for(const topic_id of ['0','01','42/replies','https://example.org/42','99999999999999999']){
  await assert.rejects(readV2exTopic({topic_id},{token,fetchJson}),{kind:'invalid_input'});
 }
 assert.equal(calls,0);
});

test('bearer transport rejects targets outside the exact V2EX read routes',async()=>{
 for(const value of [
  'https://example.org/api/v2/topics/42',
  'http://www.v2ex.com/api/v2/topics/42',
  'https://www.v2ex.com/api/v2/topics/42?token=fixture',
  'https://www.v2ex.com/api/v2/topics/42/boost',
  'https://www.v2ex.com/api/v2/nodes/python/topics',
  'https://www.v2ex.com/api/v2/topics/42/replies?p=1&extra=2',
  'https://www.v2ex.com/api/v2/topics/42/replies?p=1001',
 ]){
  await assert.rejects(getBytes(new URL(value),{bearerToken:token}),error=>{
   assert.equal(error.kind,'unsafe_url');
   assert.equal(error.message.includes(token),false);
   return true;
  });
 }
});

test('authenticated V2EX reads fail before DNS when Node HTTP header logging is enabled',()=>{
 const script=[
  "import {getBytes} from './network.mjs';",
  "try { await getBytes(new URL('https://www.v2ex.com/api/v2/topics/42'),{bearerToken:process.env.RESEARCH_HUB_OSS_V2EX_TOKEN}); }",
  "catch(error) { process.stdout.write(error.kind); }",
 ].join(' ');
 for(const mode of ['http','https']){
  const child=spawnSync(process.execPath,['--input-type=module','-e',script],{
   cwd:new URL('..',import.meta.url),encoding:'utf8',timeout:5000,
   env:{PATH:process.env.PATH??'',NODE_DEBUG:mode,RESEARCH_HUB_OSS_V2EX_TOKEN:token},
  });
  assert.equal(child.status,0,child.error?.message??child.stderr);
  assert.equal(child.stdout,'invalid_configuration');
  assert.equal(child.stderr.includes(token),false);
  assert.equal(child.stderr,'');
 }
});
