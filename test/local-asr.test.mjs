import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { transcribeLocalAudio } from '../local-asr.mjs';

function wav() {
  const data = Buffer.alloc(32_044);
  data.write('RIFF');
  data.writeUInt32LE(data.length-8,4);
  data.write('WAVEfmt ',8);
  Buffer.from('1000000001000100803e0000007d000002001000','hex').copy(data,16);
  data.write('data',36);
  data.writeUInt32LE(32_000,40);
  return data;
}

test('passes only the checked sample to the CPU recognizer, caps timings, and removes its temporary files',async t=>{
  const root = await mkdtemp(join(tmpdir(),'asr-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file = 'fixture.wav';
  await writeFile(join(root,file),wav());
  let working;
  const settings = {inputDir:root,cli:join(root,'whisper-cli'),model:join(root,'model.bin')};
  const result = await transcribeLocalAudio({file,language:'en'},{...settings,execute:async(command,args,options)=>{
    assert.equal(command,settings.cli);
    assert.equal(args[1],settings.model);
    assert.equal(options.timeout,45_000);
    assert.deepEqual(options.env,{LANG:'C'});
    assert.ok(args.includes('-ng'));
    assert.deepEqual(await readFile(args[3]),wav());
    working=options.cwd;
    await assert.rejects(transcribeLocalAudio({file},settings),{kind:'busy'});
    await writeFile(args.at(-1)+'.json',JSON.stringify({transcription:[{offsets:{from:0,to:1020},text:'  Synthetic words  '}]}));
  }});
  assert.deepEqual(result.segments,[{start_ms:0,end_ms:1000,text:'Synthetic words'}]);
  assert.equal(result.audio_end_ms,1000);
  assert.equal(result.timing,'estimated');
  assert.ok(!JSON.stringify(result).includes(root));
  await assert.rejects(readFile(join(working,'sample.wav')),{code:'ENOENT'});
});

test('rejects unconfigured, traversing, malformed and symlink input before execution',async t=>{
  const root = await mkdtemp(join(tmpdir(),'asr-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const settings={inputDir:root,cli:join(root,'whisper-cli'),model:join(root,'model.bin'),execute:()=>assert.fail('unexpected recognizer')};
  await writeFile(join(root,'malformed.wav'),'not audio');
  await writeFile(join(root,'target.wav'),wav());
  await symlink(join(root,'target.wav'),join(root,'link.wav'));
  await assert.rejects(transcribeLocalAudio({file:'fixture.wav'},{inputDir:'',cli:'',model:''}),{
    kind:'not_configured',message:'Configure the ASR input directory, whisper-cli and model paths to use this tool.'});
  await assert.rejects(transcribeLocalAudio({file:'fixture.wav'},{inputDir:root,cli:'',model:''}),{
    kind:'not_configured',message:'Configure the ASR input directory, whisper-cli and model paths to use this tool.'});
  for (const [file,kind] of [
    ['../outside.wav','invalid_input'],['malformed.wav','invalid_audio'],['link.wav','local_input_denied'],['missing.wav','not_found'],
  ]) await assert.rejects(transcribeLocalAudio({file},settings),{kind});
});

test('classifies an ASR timeout and a malformed output, and releases the processing slot',async t=>{
  const root = await mkdtemp(join(tmpdir(),'asr-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file='fixture.wav';
  await writeFile(join(root,file),wav());
  const settings={inputDir:root,cli:join(root,'whisper-cli'),model:join(root,'model.bin')};
  await assert.rejects(transcribeLocalAudio({file},{...settings,execute:async()=>{throw {killed:true};}}),{kind:'timeout'});
  await assert.rejects(transcribeLocalAudio({file},{...settings,execute:async(_cmd,args)=>{
    await writeFile(args.at(-1)+'.json','{"transcription":[{"offsets":{"from":20,"to":10},"text":"Invalid"}]}');
  }}),{kind:'invalid_asr_result'});
});
