import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_AUDIO_BYTES, transcribeLocalAudio } from '../local-asr.mjs';
import { transcribeAuthorizedPublicAudio } from '../public-audio.mjs';

function wav() {
  const data=Buffer.alloc(32_044);
  data.write('RIFF');
  data.writeUInt32LE(data.length-8,4);
  data.write('WAVEfmt ',8);
  Buffer.from('1000000001000100803e0000007d000002001000','hex').copy(data,16);
  data.write('data',36);
  data.writeUInt32LE(32_000,40);
  return data;
}

test('downloads an attested WAV from the configured origin into bounded local CPU ASR and removes temp files',async t=>{
  const root=await mkdtemp(join(tmpdir(),'public-audio-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cli=join(root,'whisper-cli');
  const model=join(root,'model.bin');
  let working;
  const result=await transcribeAuthorizedPublicAudio({
    url:'https://media.example.org/audio/fixture.wav',rights_holder_authorized:true,language:'en',
  },{
    env:{RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN:'https://media.example.org',RESEARCH_HUB_ASR_CLI:cli,RESEARCH_HUB_ASR_MODEL:model},
    fetchBytes:async(url,options)=>{
      assert.equal(url.href,'https://media.example.org/audio/fixture.wav');
      assert.equal(options.maxBytes,MAX_AUDIO_BYTES);
      assert.equal(Object.hasOwn(options,'returnRedirects'),false);
      assert.match(options.accept,/audio\/wav/);
      assert.ok(options.accept.split(', ').includes('audio/vnd.wave'));
      assert.equal(options.signal.aborted,false);
      return {status:200,body:wav()};
    },
    execute:async(command,args,options)=>{
      assert.equal(command,cli);
      assert.equal(args[1],model);
      assert.equal(options.timeout,45_000);
      assert.deepEqual(options.env,{LANG:'C'});
      assert.ok(args.includes('-ng'));
      assert.deepEqual(await readFile(args[3]),wav());
      working=options.cwd;
      await writeFile(args.at(-1)+'.json',JSON.stringify({transcription:[{offsets:{from:0,to:1200},text:'Authorized words'}]}));
    },
  });
  assert.equal(result.input_source_method,'authorized_public_https');
  assert.equal(result.source_url,'https://media.example.org/audio/fixture.wav');
  assert.equal(result.rights_holder_authorization,'caller_attested');
  assert.deepEqual(result.segments,[{start_ms:0,end_ms:1000,text:'Authorized words'}]);
  await assert.rejects(stat(working),{code:'ENOENT'});
});

test('requires caller authorization, operator origin, and absolute local ASR configuration before fetching',async()=>{
  let calls=0;
  const fetchBytes=async()=>{calls++;return {body:wav()};};
  await assert.rejects(transcribeAuthorizedPublicAudio({url:'https://media.example.org/a.wav'},
    {fetchBytes}),{kind:'authorization_required'});
  await assert.rejects(transcribeAuthorizedPublicAudio({url:'https://media.example.org/a.wav',rights_holder_authorized:true},
    {env:{},fetchBytes}),{kind:'not_configured'});
  await assert.rejects(transcribeAuthorizedPublicAudio({url:'https://media.example.org/a.wav',rights_holder_authorized:true},
    {env:{RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN:'https://media.example.org'},fetchBytes}),{kind:'not_configured'});
  assert.equal(calls,0);
});

test('rejects other origins, URL credentials, queries, video sites, redirects and oversized responses before ASR',async()=>{
  const env={RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN:'https://media.example.org',
    RESEARCH_HUB_ASR_CLI:'/usr/local/bin/whisper-cli',RESEARCH_HUB_ASR_MODEL:'/models/whisper.bin'};
  let calls=0;
  const fetchBytes=async()=>{calls++;return {body:wav()};};
  const execute=async()=>assert.fail('audio must not reach ASR');
  for(const [url,kind] of [
    ['https://other.example.org/a.wav','origin_not_allowed'],
    ['https://user:secret@media.example.org/a.wav','unsafe_url'],
    ['https://media.example.org/a.wav?token=secret','unsafe_url'],
    ['https://media.example.org/a.wav?','unsafe_url'],
    ['https://media.example.org/a.wav#fragment','unsafe_url'],
    ['https://media.example.org/a.wav#','unsafe_url'],
    ['https://www.youtube.com/a.wav','unsafe_url'],
    ['https://cdn.bilibili.com/a.wav','unsafe_url'],
  ]) await assert.rejects(transcribeAuthorizedPublicAudio({url,rights_holder_authorized:true},{env,fetchBytes,execute}),{kind});
  assert.equal(calls,0);
  await assert.rejects(transcribeAuthorizedPublicAudio({url:'https://media.example.org/a.wav',rights_holder_authorized:true},
    {env,fetchBytes:async()=>({status:302}),execute}),{kind:'upstream_redirect'});
  await assert.rejects(transcribeAuthorizedPublicAudio({url:'https://media.example.org/a.wav',rights_holder_authorized:true},
    {env,fetchBytes:async()=>({status:302,location:'/other.wav'}),execute}),{kind:'upstream_redirect'});
  await assert.rejects(transcribeAuthorizedPublicAudio({url:'https://media.example.org/a.wav',rights_holder_authorized:true},
    {env,fetchBytes:async()=>({status:200,body:Buffer.alloc(MAX_AUDIO_BYTES+1)}),execute}),{kind:'invalid_audio'});
});

test('uses the shared WAV validator for downloaded content',async()=>{
  const env={RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN:'https://media.example.org',
    RESEARCH_HUB_ASR_CLI:'/usr/local/bin/whisper-cli',RESEARCH_HUB_ASR_MODEL:'/models/whisper.bin'};
  await assert.rejects(transcribeAuthorizedPublicAudio({url:'https://media.example.org/a.wav',rights_holder_authorized:true},
    {env,fetchBytes:async()=>({status:200,body:Buffer.from('not audio')}),
      execute:async()=>assert.fail('invalid WAV must be rejected before ASR')}),
  {kind:'invalid_audio'});
});

test('shares one slot across HTTPS download and local ASR and releases it after a failed download',async()=>{
  const env={RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN:'https://media.example.org',
    RESEARCH_HUB_ASR_CLI:'/usr/local/bin/whisper-cli',RESEARCH_HUB_ASR_MODEL:'/models/whisper.bin'};
  const input={url:'https://media.example.org/sample.wav',rights_holder_authorized:true};
  const waiting=Promise.withResolvers();
  const entered=Promise.withResolvers();
  const first=transcribeAuthorizedPublicAudio(input,{env,fetchBytes:()=>{
    entered.resolve();
    return waiting.promise;
  }});
  const failed=assert.rejects(first,/download failed/);
  try {
    await entered.promise;
    await assert.rejects(transcribeAuthorizedPublicAudio(input,{env,
      fetchBytes:async()=>assert.fail('busy requests must not open another connection')}),{kind:'busy'});
    await assert.rejects(transcribeLocalAudio({file:'sample.wav'},{
      inputDir:tmpdir(),cli:env.RESEARCH_HUB_ASR_CLI,model:env.RESEARCH_HUB_ASR_MODEL,
    }),{kind:'busy'});
  } finally {
    waiting.reject(new Error('download failed'));
    await failed;
  }
  await assert.rejects(transcribeAuthorizedPublicAudio(input,{env,
    fetchBytes:async()=>({status:302})}),{kind:'upstream_redirect'});
});
