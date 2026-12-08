import {getJson, pace, ReaderError} from './network.mjs';

const api='https://www.v2ex.com/api/v2/';
const tokenName='RESEARCH_HUB_OSS_V2EX_TOKEN';
const nodePattern=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const idPattern=/^[1-9]\d{0,14}$/;
const maxTopicChars=6000;
const maxReplyChars=1500;
const v2exRequests=pace(6100);
const directRequest=(_signal,request)=>request();
const malformed=()=>new ReaderError('invalid_upstream_response','V2EX returned unexpected data.');
const isRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const integer=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const clip=(value,max)=>value.slice(0,max).toWellFormed();
const nodeUrl=name=>'https://www.v2ex.com/go/'+name;
const topicUrl=id=>'https://www.v2ex.com/t/'+id;
const retrieved=()=>new Date().toISOString();

function nodeName(value){
  if(typeof value!=='string'||!nodePattern.test(value))throw new ReaderError('invalid_input','Use one V2EX node name.');
  return value.toLowerCase();
}

function credential(value){
  if(typeof value!=='string'||!/^[\x21-\x7e]{1,512}$/.test(value)){
    throw new ReaderError('not_configured','Set '+tokenName+' to use this V2EX tool.');
  }
  return value;
}

function unwrap(data){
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

function optionalText(value,max){
  if(value===undefined||value===null)return null;
  if(typeof value!=='string')throw malformed();
  return clip(value,max);
}

function optionalCreated(value){
  if(value===undefined||value===null)return null;
  const seconds=integer(value);
  if(seconds===null||seconds>8_640_000_000_000)throw malformed();
  return new Date(seconds*1000).toISOString();
}

function nodeRecord(data,name){
  const raw=unwrap(data);
  if(!isRecord(raw)||typeof raw.name!=='string'||raw.name.toLowerCase()!==name||
     integer(raw.id)===null||raw.id===0||typeof raw.title!=='string'||!raw.title.trim()){
    throw malformed();
  }
  return {
    id:String(raw.id),
    name,
    title:clip(raw.title,200),
    title_alternative:optionalText(raw.title_alternative,200),
    topic_count:integer(raw.topics),
    stars:integer(raw.stars),
    source_url:nodeUrl(name),
  };
}

function topicRecord(raw,{topicId,node}={}){
  if(!isRecord(raw)||integer(raw.id)===null||raw.id===0||String(raw.id)!==(topicId??String(raw.id))||
     typeof raw.title!=='string'||!raw.title.trim()||typeof raw.content!=='string'||
     integer(raw.replies)===null){
    throw malformed();
  }
  if(node!==undefined&&raw.node?.name!==undefined&&
     (typeof raw.node.name!=='string'||raw.node.name.toLowerCase()!==node)){
    throw malformed();
  }
  return {
    id:String(raw.id),
    title:clip(raw.title,300),
    content:clip(raw.content,maxTopicChars),
    content_truncated:raw.content.length>maxTopicChars,
    reply_count:raw.replies,
    created_at:optionalCreated(raw.created),
    author:isRecord(raw.member)?optionalText(raw.member.username,100):null,
    node:isRecord(raw.node)?optionalText(raw.node.name,100):node??null,
    source_url:topicUrl(String(raw.id)),
  };
}

function repliesRecord(raw,page,limit){
  if(!Array.isArray(raw))throw malformed();
  const items=raw.slice(0,limit).map(item=>{
    if(!isRecord(item)||integer(item.id)===null||item.id===0||typeof item.content!=='string')throw malformed();
    return {
      id:String(item.id),
      content:clip(item.content,maxReplyChars),
      content_truncated:item.content.length>maxReplyChars,
      created_at:optionalCreated(item.created),
      author:isRecord(item.member)?optionalText(item.member.username,100):null,
    };
  });
  return {page,status:raw.length?'ok':'empty',items,truncated:raw.length>limit};
}

function endpoint(path,params){
  const url=new URL(path,api);
  if(url.protocol!=='https:'||url.hostname!=='www.v2ex.com'||url.port||
      !/^\/api\/v2\/(?:nodes\/[A-Za-z0-9_-]{1,64}(?:\/topics)?|topics\/[1-9]\d{0,14}(?:\/replies)?)$/.test(url.pathname)){
    throw new ReaderError('unsafe_url','V2EX requests are limited to documented read endpoints.');
  }
  if(params)url.search=new URLSearchParams(params);
  return url;
}

function replyFailure(error){
  const kinds=new Set(['not_found','upstream_denied','rate_limited','busy','timeout','invalid_upstream_response',
    'upstream_error','network_error','dns_failed','response_too_large','unsafe_url']);
  const kind=error instanceof ReaderError&&kinds.has(error.kind)?error.kind:'upstream_error';
  const status=error instanceof ReaderError&&Number.isInteger(error.upstreamStatus)?error.upstreamStatus:null;
  const messages={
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
    unsafe_url:'The V2EX request was rejected by network safety checks.',
  };
  return {kind,message:messages[kind],...(status?{upstream_status:status}:{})};
}

function createReader({fetchJson=getJson,token=process.env[tokenName],schedule}={}){
  const pat=credential(token);
  const pacing=schedule??(fetchJson===getJson?v2exRequests:directRequest);
  const signal=AbortSignal.timeout(15_000);
  const request=async url=>{
    try{return await pacing(signal,()=>fetchJson(url,{signal,accept:'application/json',bearerToken:pat}));}
    catch(error){
      if(error?.name==='AbortError'||error?.name==='TimeoutError'){
        throw new ReaderError('timeout','The V2EX request exceeded its time limit.');
      }
      throw error;
    }
  };
  return {request,signal};
}

export async function readV2exNode({node_name},{fetchJson=getJson,token=process.env[tokenName],schedule}={}){
  const name=nodeName(node_name);
  const {request}=createReader({fetchJson,token,schedule});
  const node=nodeRecord(await request(endpoint('nodes/'+name)),name);
  return {status:'ok',platform:'v2ex',source_url:node.source_url,retrieved_at:retrieved(),node};
}

export async function readV2exNodeTopics({node_name,page=1,limit=5,query},
  {fetchJson=getJson,token=process.env[tokenName],schedule}={}){
  const name=nodeName(node_name);
  if(!Number.isSafeInteger(page)||page<1||page>1000||!Number.isInteger(limit)||limit<1||limit>10||
      (query!==undefined&&(typeof query!=='string'||!query.trim()||query.trim().length>200||
       /[\u0000-\u001f\u007f]/.test(query)))){
    throw new ReaderError('invalid_input','Use a node page from 1 to 1000, a limit from 1 to 10, and an optional literal query.');
  }
  const q=query?.trim();
  const {request}=createReader({fetchJson,token,schedule});
  const raw=unwrap(await request(endpoint('nodes/'+name+'/topics',{p:String(page)})));
  if(!Array.isArray(raw))throw malformed();
  const candidates=[];
  let invalid=0;
  for(const entry of raw){
    try{candidates.push({record:topicRecord(entry,{node:name}),source:entry});}
    catch(error){
      if(!(error instanceof ReaderError)||error.kind!=='invalid_upstream_response')throw error;
      invalid++;
    }
  }
  const filtered=q===undefined?candidates:candidates.filter(({source})=>
    [source.title,source.content].some(value=>typeof value==='string'&&value.toLocaleLowerCase().includes(q.toLocaleLowerCase())));
  const selected=filtered.slice(0,limit).map(row=>row.record);
  const omitted=Math.max(0,filtered.length-selected.length);
  return {
    status:invalid||omitted||selected.some(item=>item.content_truncated)?'partial':selected.length?'ok':'empty',
    platform:'v2ex',source_url:nodeUrl(name),retrieved_at:retrieved(),node:name,page,
    ...(q===undefined?{}:{query:q,query_scope:'one provider page'}),
    sort:'provider_order',candidates_returned:raw.length,valid_candidates:candidates.length,
    matches_found:filtered.length,results_returned:selected.length,invalid_count:invalid,omitted_count:omitted,
    results:selected,
  };
}

export async function readV2exTopic({topic_id,replies_page,reply_limit=10},
  {fetchJson=getJson,token=process.env[tokenName],schedule}={}){
  if(typeof topic_id!=='string'||!idPattern.test(topic_id)||!Number.isSafeInteger(Number(topic_id))||
      (replies_page!==undefined&&(!Number.isSafeInteger(replies_page)||replies_page<1||replies_page>1000))||
      !Number.isInteger(reply_limit)||reply_limit<1||reply_limit>20){
    throw new ReaderError('invalid_input','Use a positive numeric topic ID and an optional replies page from 1 to 1000.');
  }
  const {request}=createReader({fetchJson,token,schedule});
  const raw=await request(endpoint('topics/'+topic_id));
  const topic=topicRecord(unwrap(raw),{topicId:topic_id});
  const result={status:'ok',platform:'v2ex',source_url:topicUrl(topic_id),retrieved_at:retrieved(),topic};
  if(replies_page!==undefined){
    try{
      const replies=await request(endpoint('topics/'+topic_id+'/replies',{p:String(replies_page)}));
      result.replies=repliesRecord(unwrap(replies),replies_page,reply_limit);
    }catch(error){
      result.status='partial';
      result.replies={page:replies_page,status:'error',items:[],error:replyFailure(error)};
    }
  }
  return result;
}
