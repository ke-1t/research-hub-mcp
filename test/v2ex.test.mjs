import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {readV2exTopic} from '../v2ex.mjs';
import {decodeJsonResponse, getBytes, pace, ReaderError} from '../network.mjs';

const token='fixture-v2ex-token';
const topic={id:42,title:'Fixture topic',content:'Fixture topic body',replies:3,created:1_700_000_000,
  member:{username:'fixture-author'},node:{name:'fixture-node'}};
const envelope=result=>({success:true,result});
const input={topic_id:'42'};

 test('reads one V2EX topic from its fixed v2 endpoint with a Bearer credential',async()=>{
  let called=false;
  const result=await readV2exTopic(input,{token,fetchJson:async(url,options)=>{
    called=true;
    assert.equal(url.href,'https://www.v2ex.com/api/v2/topics/42');
    assert.equal(options.bearerToken,token);
    assert.equal(url.searchParams.has('token'),false);
    return envelope(topic);
  }});
  assert.equal(called,true);
  assert.equal(result.status,'ok');
  assert.equal(result.source_url,'https://www.v2ex.com/t/42');
  assert.deepEqual(result.topic,{id:'42',title:'Fixture topic',content:'Fixture topic body',content_truncated:false,
    reply_count:3,created_at:'2023-11-14T22:13:20.000Z',author:'fixture-author',node:'fixture-node'});
  assert.equal(JSON.stringify(result).includes(token),false);
 });

 test('optionally reads one bounded replies page and clips the returned page locally',async()=>{
  const calls=[];
  const result=await readV2exTopic({...input,replies_page:2,reply_limit:2},{token,fetchJson:async(url,options)=>{
    calls.push({url,options});
    return calls.length===1?envelope(topic):envelope([
      {id:101,content:'First reply',created:1_700_000_001,member:{username:'author-a'}},
      {id:102,content:'Second reply',created:1_700_000_002,member:{username:'author-b'}},
      {id:103,content:'Third reply',created:1_700_000_003,member:{username:'author-c'}},
    ]);
  }});
  assert.equal(calls.length,2);
  assert.equal(calls[0].url.pathname,'/api/v2/topics/42');
  assert.equal(calls[1].url.href,'https://www.v2ex.com/api/v2/topics/42/replies?p=2');
  assert.equal(calls[0].options.bearerToken,token);
  assert.deepEqual(result.replies,{page:2,status:'ok',truncated:true,items:[
    {id:'101',content:'First reply',content_truncated:false,created_at:'2023-11-14T22:13:21.000Z',author:'author-a'},
    {id:'102',content:'Second reply',content_truncated:false,created_at:'2023-11-14T22:13:22.000Z',author:'author-b'},
  ]});
 });

 test('reports an empty replies page without inferring there are no replies overall',async()=>{
  let n=0;
  const result=await readV2exTopic({...input,replies_page:1},{token,fetchJson:async()=>++n===1?envelope(topic):envelope([])});
  assert.equal(result.status,'ok');
  assert.equal(result.topic.reply_count,3);
  assert.deepEqual(result.replies,{page:1,status:'empty',items:[],truncated:false});
 });

 test('does not make a request when the PAT is missing or invalid',async()=>{
  let calls=0;
  const fetchJson=async()=>{calls++;return envelope(topic);};
  await assert.rejects(readV2exTopic(input,{token:null,fetchJson}),{kind:'not_configured'});
  await assert.rejects(readV2exTopic(input,{token:'fixture token with spaces',fetchJson}),{kind:'not_configured'});
  assert.equal(calls,0);
 });

 test('maps unauthorized, expired, and rate-limited topic responses without echoing provider data',async t=>{
  const cases=[
    ['unauthorized',()=>{throw new ReaderError('upstream_denied','The source denied access.',401);},'upstream_denied',401],
    ['expired',()=>({success:false,message:'Token expired'}),'upstream_denied',undefined],
    ['rate limited',()=>{throw new ReaderError('rate_limited','The source rate limited this request.',429);},'rate_limited',429],
  ];
  for(const [name,fetch,kind,status] of cases){
    await t.test(name,async()=>{
      await assert.rejects(readV2exTopic(input,{token,fetchJson:async()=>fetch()}),error=>{
        assert.equal(error.kind,kind);
        assert.equal(error.upstreamStatus,status);
        assert.equal(error.message.includes(token),false);
        assert.equal(error.message.includes('Token expired'),false);
        return true;
      });
    });
  }
 });

 test('preserves a valid topic when the optional replies request fails',async t=>{
  const cases=[
    ['unauthorized',()=>{throw new ReaderError('upstream_denied','ignored raw body '+token,401);},'upstream_denied',401],
    ['expired',()=>({success:false,message:'Token expired'}),'upstream_denied',undefined],
    ['rate limited',()=>{throw new ReaderError('rate_limited','ignored raw body '+token,429);},'rate_limited',429],
    ['malformed',()=>({success:true,result:{raw:'ignored raw body '+token}}),'invalid_upstream_response',undefined],
  ];
  for(const [name,fetch,kind,status] of cases){
    await t.test(name,async()=>{
      let n=0;
      const result=await readV2exTopic({...input,replies_page:1},{token,fetchJson:async()=>++n===1?envelope(topic):fetch()});
      assert.equal(result.status,'partial');
      assert.equal(result.topic.title,'Fixture topic');
      assert.equal(result.replies.status,'error');
      assert.equal(result.replies.error.kind,kind);
      assert.equal(result.replies.error.upstream_status,status);
      assert.equal(JSON.stringify(result).includes(token),false);
      assert.equal(JSON.stringify(result).includes('ignored raw body'),false);
    });
  }
 });

 test('fails closed on malformed topic and reply records',async t=>{
  await t.test('topic envelope',async()=>{
    await assert.rejects(readV2exTopic(input,{token,fetchJson:async()=>({success:true,result:{id:42}})}),{kind:'invalid_upstream_response'});
  });
  await t.test('mismatched ID',async()=>{
    await assert.rejects(readV2exTopic(input,{token,fetchJson:async()=>envelope({...topic,id:43})}),{kind:'invalid_upstream_response'});
  });
  await t.test('reply item',async()=>{
    let n=0;
    const result=await readV2exTopic({...input,replies_page:1},{token,fetchJson:async()=>++n===1?envelope(topic):envelope([{id:'bad',content:'fixture'}])});
    assert.equal(result.status,'partial');
    assert.equal(result.topic.id,'42');
    assert.equal(result.replies.error.kind,'invalid_upstream_response');
  });
 });

 test('validates topic IDs before building a request URL',async t=>{
  for(const topic_id of ['0','01','42/replies','https://evil.example/42','99999999999999999']){
    await t.test(topic_id,async()=>{
      let calls=0;
      await assert.rejects(readV2exTopic({topic_id},{token,fetchJson:async()=>{calls++;return envelope(topic);}}),{kind:'invalid_input'});
      assert.equal(calls,0);
    });
  }
 });

 test('rejects redirects without following or exposing their location or body',()=>{
  const secret='fixture-secret';
  assert.throws(()=>decodeJsonResponse({status:302,location:`https://other.example/collect?token=${secret}`,
    body:Buffer.from(`upstream body ${secret}`),type:'application/json'}),error=>{
    assert.equal(error.kind,'invalid_upstream_response');
    assert.equal(error.message.includes(secret),false);
    assert.equal(error.message.includes('other.example'),false);
    return true;
  });
 });

 test('rejects bearer requests outside the exact V2EX topic and replies paths before DNS',async()=>{
  for(const value of [
    'https://example.com/api/v2/topics/42',
    'https://www.v2ex.com/api/v2/nodes/python',
    'https://www.v2ex.com/api/v2/topics/42?token=fixture',
    'https://www.v2ex.com/api/v2/topics/42/replies?p=1&other=2',
    'https://www.v2ex.com/api/v2/topics/42/replies?p=1001',
  ]){
    await assert.rejects(getBytes(new URL(value),{bearerToken:token}),error=>{
      assert.ok(['unsafe_url','invalid_configuration'].includes(error.kind));
      assert.equal(error.message.includes(token),false);
      return true;
    });
  }
 });

 test('fails closed before authenticated transport when NODE_DEBUG enables HTTP or HTTPS logging',()=>{
  const moduleUrl=new URL('../v2ex.mjs',import.meta.url).href;
  const networkUrl=new URL('../network.mjs',import.meta.url).href;
  const script=`import {readV2exTopic} from ${JSON.stringify(moduleUrl)}; import {getBytes} from ${JSON.stringify(networkUrl)}; let authenticated; try { await readV2exTopic({topic_id:'42'}); authenticated='unexpected-success'; } catch (error) { authenticated=error.kind+'|'+error.message; } let anonymous; try { await getBytes(null); } catch (error) { anonymous=error.kind; } process.stdout.write(authenticated+'|'+anonymous);`;
  for(const section of ['http','https']){
    const child=spawnSync(process.execPath,['--input-type=module','-e',script],{
      encoding:'utf8',timeout:5000,
      env:{PATH:process.env.PATH??'',NODE_DEBUG:section,RESEARCH_HUB_OSS_V2EX_TOKEN:token},
    });
    assert.equal(child.status,0,child.error?.message??child.stderr);
    assert.match(child.stdout,/^invalid_configuration\|Authenticated requests are disabled while Node HTTP debug logging is enabled\.\|dns_failed$/);
    assert.equal(child.stderr.includes(token),false);
    assert.equal(child.stderr,'');
  }
 });

 test('V2EX request pacing reuses Retry-After cooldown and reply waits stay partial',async()=>{
  const scheduled=pace(6100);
  const signal=AbortSignal.timeout(1000);
  const limited=async()=>{
    const error=new ReaderError('rate_limited','fixture rate limit',429);
    error.retryAfter='30';
    throw error;
  };
  await assert.rejects(scheduled(signal,limited),{kind:'rate_limited'});
  let sent=false;
  await assert.rejects(scheduled(signal,async()=>{sent=true;}),{kind:'rate_limited'});
  assert.equal(sent,false);

  await assert.rejects(readV2exTopic(input,{token,
    fetchJson:async()=>assert.fail('An expired queued topic must not be sent'),
    schedule:async()=>{throw new DOMException('Fixture queue deadline','TimeoutError');},
  }),{kind:'timeout'});

  let n=0;
  const result=await readV2exTopic({...input,replies_page:1},{token,fetchJson:async()=>{
    if(++n===1)return envelope(topic);
    throw new ReaderError('timeout','fixture queue timeout');
  },schedule:async(_signal,request)=>{
    if(n===1)throw new DOMException('Fixture delay was canceled','AbortError');
    return request();
  }});
  assert.equal(result.status,'partial');
  assert.equal(result.topic.title,'Fixture topic');
  assert.equal(result.replies.error.kind,'timeout');
  assert.equal(n,1);
 });
