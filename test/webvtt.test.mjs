import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWebVtt } from '../webvtt.mjs';
import { ReaderError } from '../network.mjs';

const url='https://captions.example.org/talk.en.vtt';
const bytesOf=(text,type='text/vtt; charset=UTF-8')=>({type,body:Buffer.from(text,'utf8')});
const track='\ufeffWEBVTT\r\n\r\nNOTE source metadata\r\nIgnore\r\n\r\nintro\r\n'+
  '00:01.050 --> 00:03.225 align:start\r\n<v Host>One &amp; two <00:02.000><b>words</b></v>\r\n\r\n'+
  '00:02.700 --> 00:04.000\r\nAnother line';
const source=content=>({bytes:async()=>bytesOf(content)});

test('pages publisher VTT in order with millisecond timestamps and a revision',async()=>{
  const calls=[];
  const options={bytes:async (request,{accept,signal})=>{
    calls.push(request.href);
    assert.equal(accept,'text/vtt, text/plain;q=0.8');
    assert.ok(signal instanceof AbortSignal);
    return request.href===url?{location:'/track.vtt'}:bytesOf(track);
  }};
  const first=await readWebVtt({url,limit:1},options);
  assert.deepEqual(calls,[url,'https://captions.example.org/track.vtt']);
  assert.equal(first.source_url,calls.at(-1));
  assert.equal(first.status,'ok');
  assert.equal(first.cues_observed,2);
  assert.equal(first.next_offset,1);
  assert.deepEqual(first.cues,[{start_ms:1050,end_ms:3225,text:'One & two words',text_truncated:false}]);
  const second=await readWebVtt({url,offset:1,track_revision:first.track_revision},options);
  assert.equal(second.next_offset,null);
  assert.equal(second.cues[0].start_ms,2700);
  await assert.rejects(readWebVtt({url,offset:2,track_revision:first.track_revision},options),{kind:'invalid_input'});
  await assert.rejects(readWebVtt({url,offset:1},options),{kind:'invalid_input'});
  await assert.rejects(readWebVtt({url,offset:1,track_revision:'0'.repeat(64)},options),{kind:'track_changed'});
});

test('distinguishes an empty track, malformed cues and text clipping',async()=>{
  const empty=await readWebVtt({url},source('WEBVTT\n\nNOTE fixture'));
  assert.equal(empty.status,'empty');
  const damaged=track+'\n\n99:00.000 --> 99:01.000\nBad timestamp\n\n'+
    '00:04.000 --> 00:05.000\n'+'x'.repeat(599)+'🎧';
  const report=await readWebVtt({url},source(damaged));
  assert.equal(report.status,'partial');
  assert.equal(report.skipped_blocks,1);
  assert.equal(report.cues.at(-1).text.length,599);
  assert.equal(report.cues.at(-1).text_truncated,true);
  await assert.rejects(readWebVtt({url},source('WEBVTT\n\nbroken content')),{kind:'invalid_upstream_response'});
  await assert.rejects(readWebVtt({url},source('WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:90000,LOCAL:00:00:00.000')),
    {kind:'invalid_upstream_response'});
});

test('restricts source URLs and redirects, checks media type and propagates access failures',async()=>{
  let calls=0;
  const redirect={bytes:async()=>{calls++;return {location:'https://other.example.org/track.vtt'};}};
  await assert.rejects(readWebVtt({url:'https://youtube.com/api/timedtext'},redirect),{kind:'unsafe_url'});
  await assert.rejects(readWebVtt({url:'https://captions.example.org/track?token=fixture'},redirect),{kind:'unsafe_url'});
  await assert.rejects(readWebVtt({url:'https://captions.example.org/track?X-Goog-Signature=fixture'},redirect),
    {kind:'unsafe_url'});
  assert.equal(calls,0);
  await assert.rejects(readWebVtt({url},redirect),{kind:'unsafe_url'});
  assert.equal(calls,1);
  await assert.rejects(readWebVtt({url},{bytes:async()=>bytesOf(track,'text/html')}),{kind:'invalid_upstream_response'});
  await assert.rejects(readWebVtt({url},{bytes:async()=>({body:Buffer.from([0xff]),type:'text/vtt'})}),
    {kind:'invalid_upstream_response'});
  for(const [kind,status] of [['upstream_denied',403],['not_found',404],['rate_limited',429],['timeout',undefined]]){
    await assert.rejects(readWebVtt({url},{bytes:async()=>{throw new ReaderError(kind,'fixture',status);}}),
      error=>error instanceof ReaderError&&error.kind===kind&&error.upstreamStatus===status);
  }
});

test('accepts a descriptive header and NOTE cue ID, retaining ruby base text',async()=>{
  const text='WEBVTT opening --> closing\n\nSTYLE \t\n::cue { color: white }\n\n'+
    'NOTE omitted comment\n\nNOTE Intro\n00:01.000 --> 00:02.000\n'+
    '<ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>を読む';
  const out=await readWebVtt({url},source(text));
  assert.equal(out.status,'ok');
  assert.equal(out.skipped_blocks,0);
  assert.deepEqual(out.cues,[{start_ms:1000,end_ms:2000,text:'漢字を読む',text_truncated:false}]);
});

test('reads a valid .vtt file labeled as plain text while requiring a direct caption path',async()=>{
  const plain=content=>({bytes:async()=>bytesOf(content,'text/plain; charset=UTF-8')});
  const result=await readWebVtt({url,limit:1},plain(track));
  assert.equal(result.cues_observed,2);
  assert.equal(result.next_offset,1);
  assert.equal(result.cues.length,1);
  const continuation={url,limit:1,offset:result.next_offset,track_revision:result.track_revision};
  const page=await readWebVtt(continuation,plain(track));
  assert.equal(page.cues[0].start_ms,2700);
  assert.equal(page.next_offset,null);
  assert.equal(page.track_revision,result.track_revision);
  await assert.rejects(readWebVtt(continuation,plain(track.replace('Another line','Updated line'))),
    {kind:'track_changed'});
  await assert.rejects(readWebVtt({url},{bytes:async()=>({type:'text/plain',body:Buffer.from([0xff])})}),
    {kind:'invalid_upstream_response'});
  await assert.rejects(readWebVtt({url:'https://captions.example.org/download'},plain(track)),
    {kind:'invalid_upstream_response'});
  await assert.rejects(readWebVtt({url},plain('An ordinary text file.')),{kind:'invalid_upstream_response'});
});
