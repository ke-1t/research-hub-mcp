import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { readBilibiliAuthorizedArchive } from '../bilibili-open.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/bilibili-open-archive.json',import.meta.url),'utf8'));
const credentials = {
  clientId:'fixture-client-id',
  appSecret:'fixture-app-secret',
  accessToken:'fixture-access-token',
};
const testEnvironment = {
  BILIBILI_OPEN_PLATFORM_CLIENT_ID:credentials.clientId,
  BILIBILI_OPEN_PLATFORM_APP_SECRET:credentials.appSecret,
  BILIBILI_OPEN_PLATFORM_ACCESS_TOKEN:credentials.accessToken,
};
const response = payload => new Response(JSON.stringify(payload),{
  status:200,
  headers:{'content-type':'application/json; charset=utf-8'},
});

test('requests one creator-authorized archive with the official GET v2 signature and returns metadata only',async()=>{
  let request;
  const out = await readBilibiliAuthorizedArchive({resource_id:'BV1MW421X7gM'},{
    env:testEnvironment,
    now:()=>1_729_154_751_000,
    nonce:()=> 'fixture-nonce',
    fetchImpl:async(url,options)=>{request={url,options};return response(fixture);},
  });
  const headers = new Headers(request.options.headers);
  const signed = {
    'x-bili-accesskeyid':credentials.clientId,
    'x-bili-content-md5':createHash('md5').update('').digest('hex'),
    'x-bili-signature-method':'HMAC-SHA256',
    'x-bili-signature-nonce':'fixture-nonce',
    'x-bili-signature-version':'2.0',
    'x-bili-timestamp':'1729154751',
  };
  const canonical = Object.keys(signed).sort().map(name=>`${name}:${signed[name]}`).join('\n');
  assert.equal(new URL(request.url).origin,'https://member.bilibili.com');
  assert.equal(new URL(request.url).pathname,'/arcopen/fn/archive/view');
  assert.equal(new URL(request.url).searchParams.get('resource_id'),'BV1MW421X7gM');
  assert.equal(request.options.method,'GET');
  assert.equal(request.options.body,undefined);
  assert.equal(request.options.redirect,'error');
  assert.equal(headers.get('access-token'),credentials.accessToken);
  assert.equal(headers.get('x-bili-accesskeyid'),credentials.clientId);
  assert.equal(headers.get('x-bili-content-md5'),signed['x-bili-content-md5']);
  assert.equal(headers.get('authorization'),createHmac('sha256',credentials.appSecret).update(canonical).digest('hex'));
  assert.equal(out.provider,'bilibili_open_platform');
  assert.equal(out.coverage,'one_creator_authorized_archive_metadata_record');
  assert.equal(out.resource_id,'BV1MW421X7gM');
  assert.equal(out.title,'Fixture archive title');
  assert.deepEqual(out.tags,['research','fixture']);
  assert.equal(out.duration_seconds,42);
  assert.equal(out.source_url,'https://www.bilibili.com/video/BV1MW421X7gM');
  assert.equal(out.cover_url,'https://i1.hdslb.com/bfs/archive/fixture-cover.jpg');
  assert.ok(Date.parse(out.retrieved_at));
  const serialized = JSON.stringify(out);
  for (const secret of Object.values(credentials)) assert.ok(!serialized.includes(secret));
  for (const field of ['cid','filename','iframe_url','share_url','audio','media_url']) assert.ok(!Object.hasOwn(out,field));
});

test('rejects invalid resource IDs before reading credentials or contacting the provider',async()=>{
  let called = false;
  await assert.rejects(readBilibiliAuthorizedArchive({resource_id:'https://www.bilibili.com/video/BV1MW421X7gM'}, {
    env:testEnvironment,fetchImpl:async()=>{called=true;return response(fixture);},
  }),{kind:'invalid_input'});
  assert.equal(called,false);
});

test('stops before network access when dedicated application credentials are not configured',async()=>{
  let called = false;
  await assert.rejects(readBilibiliAuthorizedArchive({resource_id:'BV1MW421X7gM'}, {
    env:{},fetchImpl:async()=>{called=true;return response(fixture);},
  }),{kind:'not_configured'});
  assert.equal(called,false);
});

test('rejects credential use before network access when HTTP, HTTPS, fetch or Undici debug logging is enabled',async()=>{
  for (const [name,value] of [
    ['NODE_DEBUG','http'],
    ['NODE_DEBUG','HTTPS'],
    ['NODE_DEBUG','unrelated, undici'],
    ['NODE_DEBUG','fetch'],
    ['NODE_DEBUG','*'],
    ['NODE_DEBUG_NATIVE','https'],
  ]) {
    let called = false;
    await assert.rejects(readBilibiliAuthorizedArchive({resource_id:'BV1MW421X7gM'}, {
      env:{...testEnvironment,[name]:value},
      fetchImpl:async()=>{called=true;return response(fixture);},
    }),error=>error.kind==='unsafe_configuration' && !error.message.includes(credentials.accessToken));
    assert.equal(called,false,`${name}=${value} must be rejected before I/O`);
  }
});

test('classifies an abort while streaming the response body as a timeout',async()=>{
  const deadlineController = new AbortController();
  let bodyReadStarted;
  const reading = new Promise(resolve=>{bodyReadStarted=resolve;});
  const body = new ReadableStream({
    pull(streamController) {
      bodyReadStarted();
      return new Promise(resolve=>deadlineController.signal.addEventListener('abort',()=>{
        streamController.error(deadlineController.signal.reason);
        resolve();
      },{once:true}));
    },
  });
  const pending = readBilibiliAuthorizedArchive({resource_id:'BV1MW421X7gM'}, {
    env:testEnvironment,
    signal:deadlineController.signal,
    fetchImpl:async()=>new Response(body,{status:200,headers:{'content-type':'application/json'}}),
  });
  await reading;
  deadlineController.abort(new DOMException('deadline elapsed','TimeoutError'));
  await assert.rejects(pending,{kind:'timeout'});
});

test('does not expose upstream error text or mismatched archive data',async()=>{
  await assert.rejects(readBilibiliAuthorizedArchive({resource_id:'BV1MW421X7gM'},{
    env:testEnvironment,
    fetchImpl:async()=>response({code:127011,data:null,message:'fixture-access-token must not be returned'}),
  }),error=>error.kind==='upstream_denied' && !error.message.includes(credentials.accessToken));
  await assert.rejects(readBilibiliAuthorizedArchive({resource_id:'BV1MW421X7gM'},{
    env:testEnvironment,
    fetchImpl:async()=>response({...fixture,data:{...fixture.data,resource_id:'BV0000000000'}}),
  }),{kind:'identity_mismatch'});
});

test('recognizes the documented Bilibili cover host and account denial code',async()=>{
  const read=payload=>readBilibiliAuthorizedArchive({resource_id:'BV1MW421X7gM'},{
    env:testEnvironment,fetchImpl:async()=>response(payload),
  });
  await assert.rejects(read({code:123001,data:null}),{kind:'upstream_denied'});
  const payload={...fixture,data:{...fixture.data,cover:'https://archive.biliimg.com/bfs/archive/fixture.jpg?ignored=1'}};
  assert.equal((await read(payload)).cover_url,'https://archive.biliimg.com/bfs/archive/fixture.jpg');
  payload.data.cover='https://archive.biliimg.com:8443/bfs/archive/fixture.jpg';
  assert.equal((await read(payload)).cover_url,null);
});
