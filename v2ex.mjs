import {getJson, pace, ReaderError} from './network.mjs';

const api='https://www.v2ex.com/api/v2/';
const tokenName='RESEARCH_HUB_OSS_V2EX_TOKEN';
const idPattern=/^[1-9]\d{0,14}$/;
const maxTopicChars=6000;
const maxReplyChars=1500;
const v2exRequests=pace(6100);
const directRequest=(_signal,request)=>request();
const malformed=()=>new ReaderError('invalid_upstream_response','V2EX returned unexpected data.');
const isRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const integer=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const clip=(value,max)=>value.slice(0,max).toWellFormed();

function unwrap(data) {
  if(!isRecord(data))throw malformed();
  if(data.success===false){
    if(typeof data.message==='string'&&data.message.trim().toLowerCase()==='token expired'){
      throw new ReaderError('upstream_denied','The V2EX personal access token has expired.');
    }
    throw new ReaderError('upstream_error','V2EX reported an unsuccessful response.');
  }
  if(data.success!==true||!Object.hasOwn(data,'result'))throw malformed();
  return data.result;
}

function optionalText(value,max) {
  if(value===undefined||value===null)return null;
  if(typeof value!=='string')throw malformed();
  return clip(value,max);
}

function optionalCreated(value) {
  if(value===undefined||value===null)return null;
  const seconds=integer(value);
  if(seconds===null||seconds>8_640_000_000_000)throw malformed();
  return new Date(seconds*1000).toISOString();
}

function topicRecord(data,id) {
  const raw=unwrap(data);
  if(!isRecord(raw)||String(raw.id)!==id||typeof raw.title!=='string'||!raw.title.trim()||
      typeof raw.content!=='string'||integer(raw.replies)===null)throw malformed();
  const author=isRecord(raw.member)?optionalText(raw.member.username,100):null;
  const node=isRecord(raw.node)?optionalText(raw.node.name,100):null;
  return {
    id,
    title:clip(raw.title,300),
    content:clip(raw.content,maxTopicChars),
    content_truncated:raw.content.length>maxTopicChars,
    reply_count:raw.replies,
    created_at:optionalCreated(raw.created),
    author,
    node,
  };
}

function repliesRecord(data,page,limit) {
  const raw=unwrap(data);
  if(!Array.isArray(raw))throw malformed();
  const items=raw.slice(0,limit).map(item=>{
    if(!isRecord(item)||integer(item.id)===null||item.id===0||typeof item.content!=='string')throw malformed();
    const author=isRecord(item.member)?optionalText(item.member.username,100):null;
    return {
      id:String(item.id),
      content:clip(item.content,maxReplyChars),
      content_truncated:item.content.length>maxReplyChars,
      created_at:optionalCreated(item.created),
      author,
    };
  });
  return {page,status:raw.length?'ok':'empty',items,truncated:raw.length>limit};
}

function endpoint(path,params) {
  const url=new URL(path,api);
  if(url.protocol!=='https:'||url.hostname!=='www.v2ex.com'||url.port||
      !/^\/api\/v2\/topics\/[1-9]\d{0,14}(?:\/replies)?$/.test(url.pathname)){
    throw new ReaderError('unsafe_url','V2EX requests are limited to official topic endpoints.');
  }
  if(params)url.search=new URLSearchParams(params);
  return url;
}

function credential(value) {
  if(typeof value!=='string'||!/^[\x21-\x7e]{1,512}$/.test(value)){
    throw new ReaderError('not_configured',`Set ${tokenName} to use this tool.`);
  }
  return value;
}

const replyFailureMessages={
  not_found:'V2EX did not find the requested replies page.',
  upstream_denied:'V2EX denied access to the requested replies page.',
  rate_limited:'V2EX rate limited the replies request.',
  busy:'Too many requests are waiting for V2EX.',
  timeout:'The V2EX replies request timed out.',
  invalid_upstream_response:'V2EX returned unexpected replies data.',
  upstream_error:'V2EX could not return the requested replies page.',
  network_error:'The connection to V2EX failed.',
  dns_failed:'V2EX could not be reached.',
  response_too_large:'The V2EX response exceeded the size limit.',
  unsafe_url:'The V2EX request was rejected by the network safety checks.',
};
function replyFailure(error) {
  const kind=error instanceof ReaderError&&Object.hasOwn(replyFailureMessages,error.kind)?error.kind:'upstream_error';
  const status=error instanceof ReaderError&&Number.isInteger(error.upstreamStatus)?error.upstreamStatus:null;
  return {kind,message:replyFailureMessages[kind],...(status?{upstream_status:status}:{})};
}

export async function readV2exTopic({topic_id,replies_page,reply_limit=10},
  {fetchJson=getJson,token=process.env[tokenName],schedule}={}) {
  if(typeof topic_id!=='string'||!idPattern.test(topic_id)||!Number.isSafeInteger(Number(topic_id))){
    throw new ReaderError('invalid_input','Use a positive numeric V2EX topic ID.');
  }
  const pat=credential(token);
  const signal=AbortSignal.timeout(15_000);
  const options={signal,accept:'application/json',bearerToken:pat};
  const paced=schedule??(fetchJson===getJson?v2exRequests:directRequest);
  const request=async url=>{
    try{return await paced(signal,()=>fetchJson(url,options));}
    catch(error){
      if(error?.name==='AbortError'||error?.name==='TimeoutError'){
        throw new ReaderError('timeout','The V2EX request exceeded its time limit.');
      }
      throw error;
    }
  };
  const topic=topicRecord(await request(endpoint(`topics/${topic_id}`)),topic_id);
  const result={
    status:'ok',
    platform:'v2ex',
    source_url:`https://www.v2ex.com/t/${topic_id}`,
    retrieved_at:new Date().toISOString(),
    topic,
  };
  if(replies_page!==undefined){
    try {
      const response=await request(endpoint(`topics/${topic_id}/replies`,{p:String(replies_page)}));
      result.replies=repliesRecord(response,replies_page,reply_limit);
    } catch(error) {
      result.status='partial';
      result.replies={page:replies_page,status:'error',items:[],error:replyFailure(error)};
    }
  }
  return result;
}
