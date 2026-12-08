import { createHash } from 'node:crypto';
import { DomUtils, parseDocument } from 'htmlparser2';
import { getBytes, publicUrl, ReaderError } from './network.mjs';

export const maxWebVttOffset=50_000;
const maxCueChars=600;
const timestampPattern=/^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
const invalid=()=>new ReaderError('invalid_upstream_response','The source did not return a supported UTF-8 WebVTT track.');

function timestamp(value) {
  const match=timestampPattern.exec(value);
  if(!match)return null;
  const [,hours,minutes,seconds,millis]=match;
  const result=((Number(hours??0)*60+Number(minutes))*60+Number(seconds))*1000+Number(millis);
  return Number.isSafeInteger(result)?result:null;
}

function parseTrack(bytes) {
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw invalid();}
  const [header,...blocks]=text.replace(/\r\n?/g,'\n').trimEnd().split(/\n{2,}/);
  const [signature,...metadata]=header.split('\n');
  if(!/^WEBVTT(?:[ \t].*)?$/.test(signature)||
     metadata.some(line=>line.includes('-->')||/^X-TIMESTAMP-MAP\b/i.test(line)))throw invalid();

  const cues=[];
  let skipped=0;
  let previousStart=0;
  for(const block of blocks){
    const lines=block.split('\n');
    if(!block.includes('-->')&&/^(?:NOTE(?:[ \t]|$)|(?:STYLE|REGION)[ \t]*$)/.test(lines[0]))continue;
    const timingIndex=lines[0].includes('-->')?0:1;
    const timing=/^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+.*)?$/.exec(lines[timingIndex]??'');
    const start=timing?timestamp(timing[1]):null;
    const end=timing?timestamp(timing[2]):null;
    if(start===null||end===null||end<=start||start<previousStart){skipped++;continue;}

    const payload=lines.slice(timingIndex+1).join('\n');
    const document=parseDocument(payload.replace(/<\d{2,}(?::\d{2}){1,2}\.\d{3}>/g,''));
    for(const annotation of DomUtils.findAll(node=>node.name==='rt',document.children)){
      DomUtils.removeElement(annotation);
    }
    const plain=DomUtils.textContent(document).trim();
    if(!plain){skipped++;continue;}
    let content=plain.slice(0,maxCueChars);
    if(/[\uD800-\uDBFF]$/.test(content))content=content.slice(0,-1);
    cues.push({start_ms:start,end_ms:end,text:content,text_truncated:content.length<plain.length});
    previousStart=start;
  }
  if(!cues.length&&skipped)throw invalid();
  return {cues,skipped};
}

export async function readWebVtt({url,limit=10,offset=0,track_revision},{bytes=getBytes,
  signal=AbortSignal.timeout(15_000)}={}) {
  if(offset>0&&!track_revision)throw new ReaderError('invalid_input','Pass track_revision when continuing with an offset.');
  let source=publicUrl(url);
  let body;
  for(let i=0;i<=3;i++){
    const response=await bytes(source,{signal,accept:'text/vtt, text/plain;q=0.8'});
    if(response.body){
      const mediaType=String(response.type??'').split(';',1)[0].trim().toLowerCase();
      if(mediaType!=='text/vtt'&&!(mediaType==='text/plain'&&/\.vtt$/i.test(source.pathname)))throw invalid();
      body=response.body;
      break;
    }
    let destination;
    try{
      if(!response.location)throw invalid();
      destination=publicUrl(new URL(response.location,source).href);
    }catch{
      throw new ReaderError('unsafe_url','The caption track redirected to an invalid URL.');
    }
    if(destination.origin!==source.origin)throw new ReaderError('unsafe_url','The caption track redirected to a different origin.');
    source=destination;
  }
  if(!body)throw new ReaderError('redirect_limit','The caption track exceeded the redirect limit.');
  return pageWebVtt({sourceUrl:source.href,body,limit,offset,track_revision});
}

export function pageWebVtt({sourceUrl,body,limit,offset,track_revision}) {
  const revision=createHash('sha256').update(sourceUrl).update('\0').update(body).digest('hex');
  if(track_revision&&track_revision!==revision){
    throw new ReaderError('track_changed','The caption track changed. Start again without a continuation.');
  }
  const {cues,skipped}=parseTrack(body);
  if(offset>0&&offset>=cues.length)throw new ReaderError('invalid_input','The offset must be within the available cues.');
  const page=cues.slice(offset,offset+limit);
  const next=offset+page.length;
  return {
    status:skipped||page.some(cue=>cue.text_truncated)?'partial':page.length?'ok':'empty',
    source:'publisher_webvtt',source_url:sourceUrl,retrieved_at:new Date().toISOString(),
    coverage:'one_page_of_observed_cues',track_revision:revision,offset,
    cues_observed:cues.length,skipped_blocks:skipped,next_offset:next<cues.length?next:null,cues:page,
  };
}
