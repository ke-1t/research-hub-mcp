import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { ReaderError } from './network.mjs';

const run = promisify(execFile);
const bytesPerSecond = 32_000;
export const MAX_AUDIO_BYTES = 30*bytesPerSecond+4096;
let asrRunning = false;
const fileName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,118}\.wav$/i;
const invalidAudio = () => new ReaderError('invalid_audio','Supply a 16 kHz mono PCM WAV sample of at most 30 seconds.');
const invalidOutput = () => new ReaderError('invalid_asr_result','The recognizer did not return valid segment timings.');

async function boundedFile(path,maxBytes) {
  const handle = await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size>maxBytes) return null;
    const buffer = Buffer.alloc(stat.size+1);
    const {bytesRead} = await handle.read(buffer,0,buffer.length,0);
    return bytesRead===stat.size ? buffer.subarray(0,bytesRead) : null;
  } finally {
    await handle.close();
  }
}

function checkedWav(bytes) {
  if (!bytes || bytes.length<44 || bytes.length>MAX_AUDIO_BYTES || bytes.toString('ascii',0,4)!=='RIFF' ||
      bytes.toString('ascii',8,12)!=='WAVE' || bytes.readUInt32LE(4)!==bytes.length-8) throw invalidAudio();
  let pcm = false;
  let pcmBytes;
  let offset = 12;
  while (offset+8<=bytes.length) {
    const tag = bytes.toString('ascii',offset,offset+4);
    const length = bytes.readUInt32LE(offset+4);
    const next = offset+8+length+(length%2);
    if (next>bytes.length) throw invalidAudio();
    if (tag==='fmt ') {
      if (pcm || length<16 ||
          bytes.readUInt16LE(offset+8)!==1 || bytes.readUInt16LE(offset+10)!==1 ||
          bytes.readUInt32LE(offset+12)!==16_000 || bytes.readUInt32LE(offset+16)!==bytesPerSecond ||
          bytes.readUInt16LE(offset+20)!==2 || bytes.readUInt16LE(offset+22)!==16) throw invalidAudio();
      pcm = true;
    }
    if (tag==='data') {
      if (!pcm || pcmBytes) throw invalidAudio();
      pcmBytes = bytes.subarray(offset+8,offset+8+length);
    }
    offset = next;
  }
  const size = pcmBytes?.length;
  if (offset!==bytes.length || !size || size%2 || size>30*bytesPerSecond) throw invalidAudio();
  const audio = Buffer.alloc(44+size);
  audio.write('RIFF');
  audio.writeUInt32LE(audio.length-8,4);
  audio.write('WAVEfmt ',8);
  audio.writeUInt32LE(16,16);
  audio.writeUInt16LE(1,20);
  audio.writeUInt16LE(1,22);
  audio.writeUInt32LE(16_000,24);
  audio.writeUInt32LE(bytesPerSecond,28);
  audio.writeUInt16LE(2,32);
  audio.writeUInt16LE(16,34);
  audio.write('data',36);
  audio.writeUInt32LE(size,40);
  pcmBytes.copy(audio,44);
  return {audio,duration:Math.ceil(size*1000/bytesPerSecond)};
}

function parseSegments(bytes,duration) {
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { throw invalidOutput(); }
  if (!Array.isArray(data?.transcription) || data.transcription.length>100) throw invalidOutput();
  const segments = [];
  for (const segment of data.transcription) {
    const {from,to} = segment?.offsets ?? {};
    const text = typeof segment?.text==='string' ? segment.text.trim() : '';
    if (!text || text.length>1000 || !Number.isInteger(from) || !Number.isInteger(to) ||
        from<(segments.at(-1)?.start_ms ?? 0) || from>=duration || to<=from || to>duration+1000) {
      throw invalidOutput();
    }
    segments.push({start_ms:from,end_ms:Math.min(to,duration),text});
  }
  return segments;
}

export function validateAsrLanguage(language) {
  if (typeof language!=='string' || !/^(?:auto|[a-z]{2,3})$/.test(language)) {
    throw new ReaderError('invalid_input','Supply a supported language code.');
  }
  return language;
}

export function audioAsrConfiguration({cli=process.env.RESEARCH_HUB_ASR_CLI,model=process.env.RESEARCH_HUB_ASR_MODEL}={}) {
  if (!cli || !model) {
    throw new ReaderError('not_configured','Configure the whisper-cli and model paths to use this tool.');
  }
  if (![cli,model].every(isAbsolute)) {
    throw new ReaderError('invalid_configuration','Local ASR requires absolute paths for operator settings.');
  }
  return {cli,model};
}

async function exclusively(task) {
  if (asrRunning) throw new ReaderError('busy','One local transcription is already running.');
  asrRunning = true;
  try { return await task(); }
  finally { asrRunning = false; }
}

async function transcribeBytes(bytes,{language,file},{cli,model,execute=run}) {
  let work;
  try {
    const {audio,duration} = checkedWav(bytes);
    work = await mkdtemp(join(tmpdir(),'research-hub-asr-'));
    const audioPath = join(work,'sample.wav');
    const result = join(work,'transcript');
    await writeFile(audioPath,audio,{mode:0o600});
    try {
      await execute(cli,['-m',model,'-f',audioPath,'-l',language,'-ng','-t','2','-oj','-of',result],
        {cwd:work,env:{LANG:'C'},timeout:45_000,killSignal:'SIGKILL',maxBuffer:131_072});
    } catch (error) {
      if (error?.killed && error.code!=='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new ReaderError('timeout','The local recognizer exceeded its deadline.');
      throw new ReaderError('asr_failed','The local recognizer failed. Verify the installed CLI and model.');
    }
    let output;
    try { output = await boundedFile(result+'.json',131_072); }
    catch { throw invalidOutput(); }
    if (!output) throw invalidOutput();
    const segments = parseSegments(output,duration);
    return {provider:'whisper.cpp',source_method:'local_asr',...(file?{file}:{}),language,
      retrieved_at:new Date().toISOString(),status:segments.length?'ok':'empty',
      coverage:file?'supplied_local_audio_sample':'authorized_public_audio_sample',
      timing:'estimated',audio_end_ms:duration,segments};
  } finally {
    if (work) await rm(work,{recursive:true,force:true});
  }
}

export async function transcribeAudioBytes({audio,language='auto'}={},options={}) {
  validateAsrLanguage(language);
  const configuration=audioAsrConfiguration(options);
  const execute=options.execute??run;
  return exclusively(()=>transcribeBytes(audio,{language}, {...configuration,execute}));
}

export async function transcribeLocalAudio({file,language='auto'},{
  inputDir=process.env.RESEARCH_HUB_ASR_INPUT_DIR,
  cli=process.env.RESEARCH_HUB_ASR_CLI,
  model=process.env.RESEARCH_HUB_ASR_MODEL,
  execute=run,
}={}) {
  if (typeof file!=='string' || !fileName.test(file) || typeof language!=='string' || !/^(?:auto|[a-z]{2,3})$/.test(language)) {
    throw new ReaderError('invalid_input','Supply a WAV basename and a supported language code.');
  }
  if (!inputDir) {
    throw new ReaderError('not_configured','Configure the ASR input directory, whisper-cli and model paths to use this tool.');
  }
  if (!cli || !model) {
    throw new ReaderError('not_configured','Configure the ASR input directory, whisper-cli and model paths to use this tool.');
  }
  if (![inputDir,cli,model].every(isAbsolute)) {
    throw new ReaderError('invalid_configuration','Local ASR requires absolute paths for operator settings.');
  }
  const configuration=audioAsrConfiguration({cli,model});
  return exclusively(async()=>{
    let bytes;
    try { bytes = await boundedFile(join(inputDir,file),MAX_AUDIO_BYTES); }
    catch (error) {
      if (error?.code==='ENOENT') throw new ReaderError('not_found','The authorized WAV sample was not found.');
      throw new ReaderError('local_input_denied','The authorized WAV sample could not be opened safely.');
    }
    return transcribeBytes(bytes,{language,file},{...configuration,execute});
  });
}
