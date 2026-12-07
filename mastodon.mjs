import {parseDocument, DomUtils} from 'htmlparser2';
import {domainToASCII} from 'node:url';
import {getJson, pace, publicUrl, ReaderError} from './network.mjs';

/**
 * Anonymous, read-only Mastodon REST access. Account feeds use an exact local
 * lookup without WebFinger, then GET /api/v1/accounts/:id/statuses;
 * status reads use GET /api/v1/statuses/:id and /context. Public statuses are
 * OAuth-public and anonymous context is capped at 60 descendants and depth 20:
 * https://docs.joinmastodon.org/methods/statuses/ . Instance terms are
 * available at GET /api/v1/instance/terms_of_service; mastodon.social's current
 * terms preserve author ownership and grant no broad content-reuse licence:
 * https://mastodon.social/terms-of-service .
 */

const maxReplyLimit=20;
const upstreamReplyLimit=60;
const maxDepth=20;
const maxTextLength=1600;
const statusIdPattern=/^[1-9]\d{0,39}$/;
const canonicalStatusPath=/^\/@[A-Za-z0-9_][A-Za-z0-9._-]{0,254}\/([1-9]\d{0,39})\/?$/;
const requests=pace(1100);
const tagPattern=/^[\p{L}\p{N}_](?:[\p{L}\p{M}\p{N}_\u00b7\u30fb\u200c]{0,78}[\p{L}\p{M}\p{N}_])?$/u;
const validHashtag=tag=>tagPattern.test(tag)&&(/\p{Alphabetic}/u.test(tag)||
  (/\p{N}/u.test(tag)&&/[_\u00b7\u30fb\u200c]/u.test(Array.from(tag).slice(1,-1).join(''))));

function requestJson(url,fetch,signal){
  const get=()=>fetch(url,{signal});
  return fetch===getJson?requests(signal,get):get();
}

const invalid=()=>new ReaderError('invalid_input','Use a canonical public Mastodon status URL and a reply limit from 0 to 20.');
const malformed=()=>new ReaderError('invalid_upstream_response','Mastodon returned unexpected status data.');
const unavailable=()=>new ReaderError('upstream_denied','Mastodon did not provide this status as public content.');

const clip=(value,length)=>value.slice(0,length).toWellFormed();
const plain=value=>DomUtils.textContent(parseDocument(value.replace(/<p(?:\s[^>]*)?>|<br\s*\/?>/gi,'\n'))).trim();
const timestamp=value=>{
  if(typeof value!=='string')return null;
  const ms=Date.parse(value);
  return Number.isFinite(ms)?new Date(ms).toISOString():null;
};
const relation=(instanceUrl,statusId)=>({instance_url:instanceUrl,status_id:statusId});

function canonicalInput(value){
  let url;
  try{url=publicUrl(value);}catch(error){throw error;}
  const match=canonicalStatusPath.exec(url.pathname);
  if(url.search||!match)throw invalid();
  url.pathname=url.pathname.replace(/\/$/,'');
  return {url,statusId:match[1],path:url.pathname};
}

function canonicalSource(value,statusId,{origin,path}={}){
  if(typeof value!=='string')return null;
  let url;
  try{url=publicUrl(value);}catch{return null;}
  const match=canonicalStatusPath.exec(url.pathname);
  if(url.search||!match||(origin&&path&&url.origin!==origin)||
     (path&&url.pathname.replace(/\/$/,'')!==path)||
     (origin===url.origin&&match[1]!==statusId))return null;
  return {href:url.href,statusUrlIdMatches:!origin||url.origin===origin};
}

function normalizeStatus(raw,instanceUrl,{expectedPath}={}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||
     typeof raw.id!=='string'||!statusIdPattern.test(raw.id)||raw.visibility!=='public'||
     typeof raw.content!=='string'||!raw.account||typeof raw.account.acct!=='string'||
     raw.account.acct.length>253||/[\u0000-\u001f\u007f]/.test(raw.account.acct))return null;
  const source=canonicalSource(raw.url,raw.id,{
    origin:instanceUrl,...(expectedPath?{path:expectedPath}:{}),
  });
  const publishedAt=timestamp(raw.created_at);
  const parentId=raw.in_reply_to_id===null?null:
    typeof raw.in_reply_to_id==='string'&&statusIdPattern.test(raw.in_reply_to_id)?raw.in_reply_to_id:undefined;
  if(!source||!publishedAt||parentId===undefined)return null;
  const fullText=plain(raw.content);
  const fullWarning=typeof raw.spoiler_text==='string'?raw.spoiler_text.trim():'';
  return {
    source_id:relation(instanceUrl,raw.id),source_url:source.href,
    source_url_status_id_matches:source.statusUrlIdMatches,
    parent_id:parentId===null?null:relation(instanceUrl,parentId),
    author:clip(raw.account.acct,253),published_at:publishedAt,
    original_text:clip(fullText,maxTextLength),text_truncated:fullText.length>maxTextLength,
    content_warning:clip(fullWarning,300)||null,sensitive:typeof raw.sensitive==='boolean'?raw.sensitive:null,
    visibility:'public',replies_count:Number.isSafeInteger(raw.replies_count)&&raw.replies_count>=0?raw.replies_count:null,
    parent_status_id:parentId,
  };
}

function depthFromRoot(statusId,byId,rootId,visiting=new Set()){
  if(visiting.has(statusId))return null;
  const status=byId.get(statusId);
  if(!status||!status.parent_status_id)return null;
  if(status.parent_status_id===rootId)return 1;
  if(visiting.size>=maxDepth-1)return null;
  const next=new Set(visiting);next.add(statusId);
  const parentDepth=depthFromRoot(status.parent_status_id,byId,rootId,next);
  return parentDepth===null?null:parentDepth+1;
}

function replyFailure(error){
  const known=new Set(['busy','dns_failed','identity_mismatch','invalid_upstream_response','network_error',
    'not_found','rate_limited','response_too_large','timeout','unsafe_url','upstream_denied','upstream_error']);
  let kind=error instanceof ReaderError&&known.has(error.kind)?error.kind:null;
  if(!kind&&(error?.name==='AbortError'||error?.name==='TimeoutError'))kind='timeout';
  kind??='invalid_upstream_response';
  const messages={
    busy:'The Mastodon request queue is full.',dns_failed:'Mastodon could not resolve the instance hostname.',
    identity_mismatch:'Mastodon returned a different status identity.',
    invalid_upstream_response:'Mastodon returned an unusable context response.',
    network_error:'The connection to the Mastodon instance failed.',not_found:'Mastodon did not find the public context.',
    rate_limited:'Mastodon rate limited this request.',response_too_large:'Mastodon exceeded the response size limit.',
    timeout:'The Mastodon request exceeded its time limit.',unsafe_url:'Mastodon returned an unsafe URL.',
    upstream_denied:'Mastodon denied access to the public context.',
    upstream_error:'Mastodon returned an unsuccessful response.',
  };
  const status=error instanceof ReaderError&&Number.isSafeInteger(error.upstreamStatus)&&
    error.upstreamStatus>=400&&error.upstreamStatus<=599?error.upstreamStatus:undefined;
  return {kind,message:messages[kind],...(status?{upstream_status:status}:{})};
}

/** Read one canonical public status and one bounded public-reply page. */
export async function readMastodonStatus({url,limit=10},fetch=getJson){
  if(!Number.isInteger(limit)||limit<0||limit>maxReplyLimit)throw invalid();
  const input=canonicalInput(url);
  const instanceUrl=input.url.origin;
  const signal=AbortSignal.timeout(15_000);
  const apiUrl=(suffix='')=>new URL(`/api/v1/statuses/${input.statusId}${suffix}`,instanceUrl);
  const rootRaw=await requestJson(apiUrl(),fetch,signal);
  if(rootRaw?.visibility!=='public')throw unavailable();
  if(rootRaw?.id!==input.statusId)throw new ReaderError('identity_mismatch','Mastodon returned a different status ID.');
  const root=normalizeStatus(rootRaw,instanceUrl,{expectedPath:input.path});
  if(!root)throw malformed();
  delete root.parent_status_id;

  if(limit===0){
    return {
      platform:'mastodon',source_url:input.url.href,retrieved_at:new Date().toISOString(),
      status:'ok',coverage:'one_public_status',item:root,replies:[],limit,
      replies_status:'not_requested',descendants_received:0,descendants_eligible:0,
      omitted_count:0,excluded:{non_public:0,invalid:0,unlinked:0},truncated:false,
      identity_scope:'status IDs are local to the requested instance',
    };
  }

  let descendants=[],excluded={non_public:0,invalid:0,unlinked:0},received=0,replyError=null;
  try{
    const context=await requestJson(apiUrl('/context'),fetch,signal);
    if(!Array.isArray(context?.ancestors)||!Array.isArray(context?.descendants))throw malformed();
    received=context.descendants.length;
    const rows=context.descendants.slice(0,upstreamReplyLimit);
    const byId=new Map();
    for(const row of rows){
      if(row?.visibility!=='public'){
        if(row&&typeof row==='object'&&row.visibility!==undefined)excluded.non_public++;
        else excluded.invalid++;
        continue;
      }
      const normalized=normalizeStatus(row,instanceUrl);
      if(!normalized||normalized.source_id.status_id===input.statusId||!normalized.parent_status_id){
        excluded.invalid++;continue;
      }
      const id=normalized.source_id.status_id;
      if(byId.has(id)){excluded.invalid++;continue;}
      byId.set(id,normalized);
    }
    for(const [id,status] of byId){
      const depth=depthFromRoot(id,byId,input.statusId);
      if(depth===null||depth>maxDepth){excluded.unlinked++;continue;}
      descendants.push({...status,depth});
    }
  }catch(error){
    replyError=replyFailure(error);
  }

  const available=descendants.length;
  const remoteOriginIdsUnmatched=descendants.filter(row=>row.source_url_status_id_matches===false).length;
  descendants=descendants.slice(0,limit).map(({parent_status_id,...status})=>status);
  const unexamined=Math.max(0,received-upstreamReplyLimit);
  const omittedCount=Math.max(0,available-descendants.length)+unexamined+
    excluded.non_public+excluded.invalid+excluded.unlinked;
  const truncated=Boolean(replyError)||omittedCount>0||received>=upstreamReplyLimit;
  const repliesStatus=replyError?'error':truncated?'partial':descendants.length?'ok':'empty';
  return {
    platform:'mastodon',source_url:input.url.href,retrieved_at:new Date().toISOString(),
    status:truncated?'partial':'ok',coverage:'one_public_status_and_context_page',
    item:root,replies:descendants,limit,sort:'provider_context_order',
    replies_status:repliesStatus,descendants_received:received,descendants_eligible:available,
    omitted_count:omittedCount,excluded,truncated,
    identity_scope:'status IDs are local to the requested instance',
    remote_origin_ids_unmatched:remoteOriginIdsUnmatched,
    ...(replyError?{replies_error:replyError}:{}),
  };
}


const accountIdPattern=/^[A-Za-z0-9_-]{1,100}$/;
const accountNamePattern=/^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/;
const invalidAccount=()=>new ReaderError('invalid_input','Use a canonical profile URL or a Mastodon instance and account, with a limit from 1 to 10.');

function accountKey(value){
  if(typeof value!=='string'||!value||value.length>253)return null;
  const [name,domain,...extra]=value.replace(/^@/,'').split('@');
  if(extra.length||!accountNamePattern.test(name))return null;
  if(domain===undefined)return {name:name.toLowerCase(),domain:null};
  if(/[\s/:\\?#%\[\]\u0000-\u001f\u007f]/.test(domain))return null;
  const ascii=domainToASCII(domain).toLowerCase();
  if(ascii.length+name.length+1>253||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(ascii))return null;
  return {name:name.toLowerCase(),domain:ascii};
}

function accountInput(args){
  const hasProfile=typeof args?.profile_url==='string';
  const hasInstance=typeof args?.instance_url==='string';
  const hasAcct=typeof args?.acct==='string';
  if(hasProfile&&(hasInstance||hasAcct))throw invalidAccount();
  if(hasProfile){
    if(args.profile_url.includes('#'))throw invalidAccount();
    const instance=publicUrl(args.profile_url);
    const profile=canonicalAccountUrl(instance.href);
    if(!profile||profile.key.domain!==null)throw invalidAccount();
    return {instance,key:profile.key,profile};
  }
  if(!hasInstance||!hasAcct||args.instance_url.includes('#'))throw invalidAccount();
  const instance=publicUrl(args.instance_url);
  if(instance.pathname!=='/'||instance.search)throw invalidAccount();
  const key=accountKey(args.acct);
  if(!key)throw invalidAccount();
  return {instance,key};
}

function publicAccountProfile(value){
  if(typeof value!=='string'||value.includes('#'))return null;
  try{
    const url=publicUrl(value);
    if(url.search||url.pathname==='/')return null;
    url.pathname=url.pathname.replace(/\/$/,'');
    return url;
  }catch{return null;}
}

function canonicalAccountUrl(value){
  const url=publicAccountProfile(value);
  const match=url&&/^\/@([^/]+)$/.exec(url.pathname);
  if(!match)return null;
  try{
    const slug=decodeURIComponent(match[1]);
    const key=slug.startsWith('@')?null:accountKey(slug);
    return key?{href:url.href,origin:url.origin,key}:null;
  }catch{return null;}
}

function accountMatches(actual,profile,input){
  const {key,instance}=input;
  if(actual.name!==key.name)return false;
  if(input.profile||actual.domain===null){
    const canonical=canonicalAccountUrl(profile.href);
    if(!canonical||canonical.origin!==instance.origin||
       canonical.key.name!==key.name||canonical.key.domain!==null)return false;
  }
  // An exact qualified lookup of a local account can return a short acct when WEB_DOMAIN differs.
  if(actual.domain===null)return profile.origin===instance.origin;
  return actual.domain===key.domain;
}

/** Read one bounded page of public posts for an exactly matched Mastodon account. */
export async function readMastodonAccountFeed(args,fetch=getJson){
  const limit=args?.limit??5;
  if(!Number.isInteger(limit)||limit<1||limit>10)throw invalidAccount();
  const input=accountInput(args);
  const instance=input.instance;
  const signal=AbortSignal.timeout(15_000);
  const lookupUrl=new URL('/api/v1/accounts/lookup',instance);
  lookupUrl.searchParams.set('acct',input.key.domain?input.key.name+'@'+input.key.domain:input.key.name);
  const account=await requestJson(lookupUrl,fetch,signal);
  const profile=publicAccountProfile(account?.url);
  const actual=accountKey(account?.acct);
  if(typeof account?.id!=='string'||!accountIdPattern.test(account.id)||!actual||!profile)throw malformed();
  if(!accountMatches(actual,profile,input))throw new ReaderError('identity_mismatch','Mastodon returned a different account identity.');

  const timelineUrl=new URL(`/api/v1/accounts/${encodeURIComponent(account.id)}/statuses`,instance);
  timelineUrl.search=new URLSearchParams({limit:String(limit),exclude_reblogs:'true'}).toString();
  const rows=await requestJson(timelineUrl,fetch,signal);
  if(!Array.isArray(rows)||rows.length>limit)throw malformed();

  const posts=[],seen=new Set(),excluded={non_public:0,reblogs:0,invalid:0,duplicates:0};
  for(const raw of rows){
    if(!raw||typeof raw!=='object'||Array.isArray(raw)){excluded.invalid++;continue;}
    if(raw.visibility!=='public'){excluded.non_public++;continue;}
    if(raw.reblog){excluded.reblogs++;continue;}
    if(raw.account?.id!==account.id){excluded.invalid++;continue;}
    const post=normalizeStatus(raw,instance.origin);
    if(!post){excluded.invalid++;continue;}
    const id=post.source_id.status_id;
    if(seen.has(id)){excluded.duplicates++;continue;}
    seen.add(id);
    const {parent_status_id,...item}=post;
    posts.push(item);
  }
  const omitted_count=Object.values(excluded).reduce((sum,count)=>sum+count,0);
  return {
    platform:'mastodon',source_url:profile.href,retrieved_at:new Date().toISOString(),
    account:{acct:account.acct,profile_url:profile.href},instance_url:instance.origin,
    limit,coverage:'one_public_account_timeline_page',sort:'provider_timeline_order',
    status:omitted_count?'partial':posts.length?'ok':'empty',
    candidates_received:rows.length,posts_returned:posts.length,
    limit_reached:rows.length===limit,omitted_count,excluded,posts,
  };
}


function safeTagPage(value){
  try{return publicUrl(value).href;}catch{return null;}
}

/** Read a local hashtag page on one explicitly supplied public instance. */
export async function readMastodonTag({instance_url,hashtag,limit=5},fetch=getJson){
  const instance=publicUrl(instance_url);
  const requested=typeof hashtag==='string'?hashtag.normalize('NFKC').toLowerCase():'';
  if(instance.pathname!=='/'||instance.search||instance_url.includes('#')||!validHashtag(requested)||
      !Number.isInteger(limit)||limit<1||limit>10){
    throw new ReaderError('invalid_input','Use a Mastodon HTTPS origin, a hashtag without #, and a limit from 1 to 10.');
  }

  const signal=AbortSignal.timeout(15_000);
  let tag=requested;
  if(/[^\x00-\x7f]/.test(requested)){
    // Let the selected instance perform its own canonical hashtag folding.
    const lookup=new URL('/api/v1/tags/'+encodeURIComponent(requested),instance);
    const data=await requestJson(lookup,fetch,signal);
    if(typeof data?.name!=='string'||!validHashtag(data.name))throw malformed();
    const expectedUrl=new URL('/tags/'+encodeURIComponent(data.name),instance);
    if(typeof data.url!=='string'||safeTagPage(data.url)!==expectedUrl.href)throw malformed();
    tag=data.name;
  }
  const apiUrl=new URL('/api/v1/timelines/tag/'+encodeURIComponent(tag),instance);
  apiUrl.search=new URLSearchParams({local:'true',limit:String(limit)}).toString();
  const rows=await requestJson(apiUrl,fetch,signal);
  if(!Array.isArray(rows)||rows.length>limit)throw malformed();

  const posts=[];
  const seen=new Set();
  for(const raw of rows){
    if(raw?.visibility!=='public'||raw.reblog||
       !Array.isArray(raw.tags)||!raw.tags.some(value=>typeof value?.name==='string'&&
         value.name.normalize('NFC').toLowerCase()===tag))continue;
    const post=normalizeStatus(raw,instance.origin);
    if(!post||new URL(post.source_url).origin!==instance.origin||seen.has(raw.id))continue;
    seen.add(raw.id);
    const {parent_status_id,...item}=post;
    posts.push(item);
  }
  const omitted_count=rows.length-posts.length;
  return {platform:'mastodon',source_url:new URL('/tags/'+encodeURIComponent(tag),instance).href,
    retrieved_at:new Date().toISOString(),hashtag:tag,instance_url:instance.origin,limit,
    coverage:'one_local_public_hashtag_page',sort:'provider_timeline_order',
    status:omitted_count?'partial':posts.length?'ok':'empty',
    candidates_received:rows.length,limit_reached:rows.length===limit,omitted_count,posts};
}
