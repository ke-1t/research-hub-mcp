import {getJson, pace, ReaderError} from './network.mjs';

const api='https://www.v2ex.com/api/v2/';
const tokenName='RESEARCH_HUB_OSS_V2EX_TOKEN';
const nodePattern=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const maxPage=1000;
const maxResults=10;
const maxTopicChars=6000;
const pageRequests=pace(6100);
const directRequest=(_signal,request)=>request();
const isRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const malformed=()=>new ReaderError('invalid_upstream_response','V2EX returned unexpected node-topic data.');
const nodeUrl=name=>'https://www.v2ex.com/go/'+name;
const topicUrl=id=>'https://www.v2ex.com/t/'+id;
const retrieved=()=>new Date().toISOString();

function normalizeNode(value){
  if(typeof value!=='string'||!nodePattern.test(value)){
    throw new ReaderError('invalid_input','Use one V2EX node name.');
  }
  return value.toLowerCase();
}

function credential(value){
  if(typeof value!=='string'||value.length===0){
    throw new ReaderError('not_configured','Set '+tokenName+' in the server environment to use V2EX API v2.');
  }
  if(!/^[\x21-\x7e]{1,512}$/.test(value)){
    throw new ReaderError('invalid_configuration','The configured V2EX token is not valid for an HTTP header.');
  }
  return value;
}

function tokenExpired(data){
  return isRecord(data)&&data.success===false&&typeof data.message==='string'&&
    data.message.trim().toLowerCase()==='token expired';
}

function mapBadRequest(data){
  if(tokenExpired(data)){
    return new ReaderError('upstream_denied','V2EX denied or expired the configured personal access token.',400);
  }
  return null;
}

function unwrap(data){
  if(!isRecord(data))throw malformed();
  if(data.success===false){
    if(tokenExpired(data)){
      throw new ReaderError('upstream_denied','V2EX denied or expired the configured personal access token.');
    }
    throw new ReaderError('upstream_error','V2EX could not return the requested node-topic page.');
  }
  if(data.success!==true||!Object.hasOwn(data,'result'))throw malformed();
  return data.result;
}

function requestError(error){
  if(error instanceof ReaderError&&error.kind==='upstream_denied'){
    return new ReaderError('upstream_denied','V2EX denied the configured personal access token. It may be invalid or expired, or this node page may be restricted.',
      error.upstreamStatus);
  }
  if(error?.name==='AbortError'||error?.name==='TimeoutError'){
    return new ReaderError('timeout','The V2EX node-topic request timed out.');
  }
  return error;
}

function createRequest({fetchJson=getJson,token=process.env[tokenName],schedule}={}){
  const pat=credential(token);
  const pacing=schedule??(fetchJson===getJson?pageRequests:directRequest);
  const signal=AbortSignal.timeout(15_000);
  return async url=>{
    try{
      return await pacing(signal,()=>fetchJson(url,{
        signal,accept:'application/json',bearerToken:pat,mapBadRequest,
      }));
    }catch(error){
      throw requestError(error);
    }
  };
}

function positiveId(value){
  if(Number.isSafeInteger(value)&&value>0)return String(value);
  if(typeof value==='string'&&/^[1-9]\d{0,14}$/.test(value)&&Number.isSafeInteger(Number(value)))return value;
  return null;
}

function optionalText(value,max){
  if(value===undefined||value===null)return null;
  if(typeof value!=='string')throw malformed();
  return value.slice(0,max).toWellFormed();
}

function topicRecord(raw,node){
  const id=isRecord(raw)?positiveId(raw.id):null;
  if(!id||typeof raw.title!=='string'||!raw.title.trim())throw malformed();
  if(raw.content!==undefined&&raw.content!==null&&typeof raw.content!=='string')throw malformed();
  if(raw.replies!==undefined&&(!Number.isSafeInteger(raw.replies)||raw.replies<0))throw malformed();
  if(raw.created!==undefined&&raw.created!==null&&
      (!Number.isSafeInteger(raw.created)||raw.created<0||raw.created>8_640_000_000_000))throw malformed();
  if(raw.node!==undefined&&raw.node!==null){
    if(!isRecord(raw.node))throw malformed();
    if(raw.node.name!==undefined&&
        (typeof raw.node.name!=='string'||raw.node.name.toLowerCase()!==node))throw malformed();
  }
  if(raw.member!==undefined&&raw.member!==null&&!isRecord(raw.member))throw malformed();

  const content=optionalText(raw.content,Number.MAX_SAFE_INTEGER);
  return {
    id,
    title:raw.title.trim().slice(0,300).toWellFormed(),
    content:content===null?null:content.slice(0,maxTopicChars).toWellFormed(),
    content_truncated:content!==null&&content.length>maxTopicChars,
    reply_count:raw.replies??null,
    created_at:raw.created===undefined||raw.created===null?null:new Date(raw.created*1000).toISOString(),
    author:raw.member?optionalText(raw.member.username,100):null,
    source_url:topicUrl(id),
  };
}

function nodeTopicsUrl(node,page){
  const url=new URL('nodes/'+node+'/topics',api);
  url.searchParams.set('p',String(page));
  return url;
}

export async function readV2exNodeTopics({node_name,page=1,limit=5},
  {fetchJson=getJson,token=process.env[tokenName],schedule}={}){
  const node=normalizeNode(node_name);
  if(!Number.isSafeInteger(page)||page<1||page>maxPage||
      !Number.isInteger(limit)||limit<1||limit>maxResults){
    throw new ReaderError('invalid_input','Use a page from 1 to 1000 and a result limit from 1 to 10.');
  }
  const request=createRequest({fetchJson,token,schedule});
  const url=nodeTopicsUrl(node,page);
  const data=await request(url);
  const raw=unwrap(data);
  if(!Array.isArray(raw))throw malformed();

  const candidates=[];
  let invalidCount=0;
  for(const entry of raw){
    try{
      candidates.push(topicRecord(entry,node));
    }catch(error){
      if(!(error instanceof ReaderError)||error.kind!=='invalid_upstream_response')throw error;
      invalidCount++;
    }
  }

  const results=candidates.slice(0,limit);
  const omittedCount=Math.max(0,candidates.length-results.length);
  const contentTruncated=results.some(item=>item.content_truncated);
  const partial=invalidCount>0||omittedCount>0||contentTruncated;
  return {
    status:partial?'partial':results.length?'ok':'empty',
    platform:'v2ex',
    source_url:nodeUrl(node),
    api_source_url:url.href,
    retrieved_at:retrieved(),
    node,
    page,
    coverage:'one_node_page',
    candidates_returned:raw.length,
    results_returned:results.length,
    invalid_count:invalidCount,
    omitted_count:omittedCount,
    results,
  };
}
