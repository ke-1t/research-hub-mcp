import {parseDocument, DomUtils} from 'htmlparser2';
import {getBytes, getJson, pace, ReaderError, safeUrl} from './network.mjs';
import { readFeed } from './providers.mjs';

const invalid=()=>new ReaderError('invalid_input','Use a valid source ID or URL from the named platform.');
const malformed=()=>new ReaderError('invalid_upstream_response','The source returned unexpected data.');
const absent=()=>new ReaderError('not_found','The source did not find this item.');
const clip=(v,n=1600)=>typeof v==='string'?v.slice(0,n).toWellFormed():null;
const plain=v=>typeof v==='string'?DomUtils.textContent(parseDocument(v.replace(/<p(?:\s[^>]*)?>|<br\s*\/?>/gi,'\n'))):null;
const html=v=>clip(plain(v));
const integer=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const num=/^[1-9]\d{0,14}$/;
const stamp=v=>{
 const t=typeof v==='number'?v*1000:typeof v==='string'&&/^\d{4}-\d\d-\d\dT/.test(v)?Date.parse(v):NaN;
 return Number.isFinite(t)&&Math.abs(t)<=8.64e15?new Date(t).toISOString():null;
};
const href=(base,path,params)=>{
 const u=new URL(path,base); if(params)u.search=new URLSearchParams(params);return u;
};
function inputUrl(s,hosts){
 let u;try{u=new URL(s);}catch{throw invalid();}
 if(u.protocol!=='https:'||!hosts.includes(u.hostname)||u.port||u.username||u.password)throw invalid();
 return u;
}
const hn='https://news.ycombinator.com';
const hnUrl=id=>hn+'/item?id='+id;
const endpoint='https://hacker-news.firebaseio.com';
const api='https://public.api.bsky.app';
const mk=(platform,source_url)=>({platform,source_url,retrieved_at:new Date().toISOString()});

export function createHackerNewsFetch(fetch=getJson){
 const scheduleFirebase=pace(100);
 const scheduleIndex=pace(500);
 return async (url,{signal=AbortSignal.timeout(15_000)}={})=>{
  const schedule=url.origin===endpoint?scheduleFirebase:scheduleIndex;
  try{return await schedule(signal,()=>fetch(url,{signal}));}
  catch(error){
   if(signal.aborted)throw new ReaderError('timeout','The source did not respond within the time limit.');
   throw error;
  }
 };
}
const fetchHackerNews=createHackerNewsFetch();
const hnItem=(id,fetch,signal)=>fetch(href(endpoint,'/v0/item/'+id+'.json'),{signal});
const hnRootTypes=new Set(['story','job','poll']);
const maxSearchItemReads=24;
const maxStoryAncestors=5;

const hnUnavailable=i=>i.deleted?'deleted':i.dead?'dead':null;
function hnNode(i,depth){
   const reason=hnUnavailable(i);
   return {source_id:String(i.id),source_url:hnUrl(i.id),parent_id:i.parent?String(i.parent):null,depth,
     type:i.type??null,title:reason?null:clip(i.title,500),author:reason?null:clip(i.by,128),published_at:stamp(i.time),
     original_language:null,original_text:reason?null:html(i.text),text_truncated:!reason&&(plain(i.text)?.length??0)>1600,external_url:reason?null:safeUrl(i.url),
     reply_count:Array.isArray(i.kids)?i.kids.length:null,unavailable_reason:reason};
}

export async function readHackerNews({item,limit=10,depth=2},fetch=fetchHackerNews){
 const id=num.test(item)?item:inputUrl(item,['news.ycombinator.com']).href.match(/^https:\/\/news\.ycombinator\.com\/item\?id=([1-9]\d{0,14})$/)?.[1];
 if(!id)throw invalid();
 const signal=AbortSignal.timeout(12_000);
 const get=id=>hnItem(id,fetch,signal);
 const raw=await get(id);
 if(raw===null)throw absent();
 if(!raw||String(raw.id)!==id||!['story','comment','job','poll'].includes(raw.type??(raw.deleted?'comment':'')))throw malformed();
 const comments=[],seen=new Set([id]);let truncated=false;
 async function visit(kids,parent,level){
  if(!Array.isArray(kids)||!kids.length)return;
  if(level>depth){truncated=true;return;}
  for(const child of kids){
   if(comments.length>=limit){truncated=true;return;}
   const key=String(child);
   if(!num.test(key)||seen.has(key)){truncated=true;continue;}
   seen.add(key);
   let row,reason;
   try{row=await get(key);}catch(e){if(!(e instanceof ReaderError))throw e;reason=e.kind;}
   if(!row||String(row.id)!==key||(!row.deleted&&String(row.parent)!==parent)){
    comments.push({source_id:key,source_url:hnUrl(key),parent_id:parent,depth:level,original_text:null,unavailable_reason:reason??(row?'identity_mismatch':'not_found')});
    truncated=true;
    if(reason&&reason!=='not_found')return false;
    continue;
   }
   const normalized=hnNode(row,level);
   comments.push({...normalized,parent_id:normalized.parent_id??parent});
   if(await visit(row.kids,key,level+1)===false)return false;
  }
 }
 if(!hnUnavailable(raw))await visit(raw.kids,id,1);
 return {...mk('hacker_news',hnUrl(id)),item:hnNode(raw,0),comments,limit,depth,sort:'source_kids_order',next_cursor:null,
   coverage:'bounded_reply_tree',truncated};
}


const hnUsernamePattern=/^[A-Za-z0-9_-]{1,64}$/;
const maxHnSubmittedIds=500;
const hnProfileUrl=username=>{
 const url=new URL('/user',hn);
 url.searchParams.set('id',username);
 return url.href;
};

export async function readHackerNewsUserSubmissions({user,limit=5,offset=0},fetch=fetchHackerNews) {
 if(typeof user!=='string'||!hnUsernamePattern.test(user)||
    !Number.isInteger(limit)||limit<1||limit>10||
    !Number.isInteger(offset)||offset<0||offset>=maxHnSubmittedIds)
  throw new ReaderError('invalid_input','Use a Hacker News username and a supported submission page.');
 const started=performance.now();
 const deadline=AbortSignal.timeout(15_000);
 const boundedFetch=(url,options={})=>{
  const signal=options.signal?AbortSignal.any([options.signal,deadline]):deadline;
  return fetch(url,{...options,signal});
 };
 const profile=await boundedFetch(href(endpoint,'/v0/user/'+encodeURIComponent(user)+'.json'),{signal:deadline});
 if(profile===null)throw absent();
 if(!profile||typeof profile!=='object'||Array.isArray(profile)||typeof profile.id!=='string')
  throw malformed();
 if(profile.id!==user)throw new ReaderError('identity_mismatch','Firebase returned a different case-sensitive Hacker News user.');
 if(!Array.isArray(profile.submitted))throw malformed();
 const sourceSubmittedCount=profile.submitted.length;
 const submittedWindow=profile.submitted.slice(0,maxHnSubmittedIds);
 const seen=new Set();
 const ids=submittedWindow.map(value=>{
  if(!Number.isSafeInteger(value)||value<1)throw malformed();
  const id=String(value);
  if(seen.has(id))throw malformed();
  seen.add(id);
  return id;
 });
 const selected=ids.slice(offset,offset+limit);
 const items=[];
 let unavailable=0,identityMismatchCount=0,identityUnverified=0,unattempted=0,stoppedReason=null;
 for(const id of selected){
  const sourceUrl=hnUrl(id);
  if(stoppedReason){
   unattempted++;
   items.push({source_id:id,source_url:sourceUrl,status:'unattempted',item:null});
   continue;
  }
  try{
   const result=await readHackerNews({item:id,limit:0,depth:1},boundedFetch);
   const item=result.item;
   if(item.author!==null&&item.author!==profile.id){
    identityMismatchCount++;
    items.push({source_id:id,source_url:sourceUrl,status:'identity_mismatch',item:null});
   }else if(item.author===null&&!item.unavailable_reason){
    identityUnverified++;
    items.push({source_id:id,source_url:sourceUrl,status:'identity_unverified',item:null});
   }else if(item.unavailable_reason){
    unavailable++;
    items.push({source_id:id,source_url:sourceUrl,status:'unavailable',item});
   }else{
    items.push({source_id:id,source_url:sourceUrl,status:'ok',item});
   }
  }catch(error){
   if(!(error instanceof ReaderError))throw error;
   unavailable++;
   items.push({source_id:id,source_url:sourceUrl,status:'unavailable',item:null,
    error:{kind:error.kind,...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}});
   if(error.kind==='rate_limited'||error.kind==='timeout')stoppedReason=error.kind;
  }
 }
 const end=offset+selected.length;
 const hasMore=end<ids.length;
 const sourceTruncated=sourceSubmittedCount>maxHnSubmittedIds;
 const partialReasons=[
  ...(unavailable?['items_unavailable']:[]),
  ...(identityMismatchCount?['identity_mismatch']:[]),
  ...(identityUnverified?['identity_unverified']:[]),
  ...(unattempted?['items_unattempted']:[]),
  ...(sourceTruncated?['source_window_limit']:[]),
 ];
 return {...mk('hacker_news',hnProfileUrl(profile.id)),user:profile.id,
  status:partialReasons.length?'partial':items.length?'ok':'empty',
  source_submitted_count:sourceSubmittedCount,available_submitted_count:ids.length,offset,limit,returned_count:items.length,
  has_more:hasMore,next_offset:hasMore?end:null,source_truncated:sourceTruncated,
  ...(stoppedReason?{stopped_reason:stoppedReason}:{}),
  ...(unavailable?{unavailable_count:unavailable}:{}),
  ...(identityMismatchCount?{identity_mismatch_count:identityMismatchCount}:{}),
  ...(identityUnverified?{identity_unverified_count:identityUnverified}:{}),
  ...(unattempted?{unattempted_count:unattempted}:{}),
  ...(partialReasons.length?{partial_reasons:partialReasons}:{}),items,
  duration_ms:+(performance.now()-started).toFixed(1)};
}

export async function searchHackerNews({query,page=0,limit=5,kind='story',story_id},fetch=fetchHackerNews){
 if(!['story','comment'].includes(kind)||(story_id!==undefined&&
    (kind!=='comment'||typeof story_id!=='string'||!num.test(story_id)))){
  throw new ReaderError('invalid_input','Use a numeric story_id only when searching comments.');
 }
 const tags=story_id?kind+',story_'+story_id:kind;
 const u=href('https://hn.algolia.com','/api/v1/search',{query,page,tags,hitsPerPage:limit});
 const signal=kind==='comment'?AbortSignal.timeout(18_000):undefined;
 const d=signal?await fetch(u,{signal}):await fetch(u);
 if(!Array.isArray(d?.hits)||d.page!==page||!Number.isSafeInteger(d.nbPages)||d.nbPages<0)throw malformed();
 const indexRetrievedAt=kind==='comment'?new Date().toISOString():null;
 const next_page=page+1<d.nbPages&&page<19?page+1:null;
 const pagingLimited=page===19&&page+1<d.nbPages;
 const metadata={...mk('hacker_news',story_id?hnUrl(story_id):hn+'/'),provider:'Algolia HN Search',query,page,next_page,limit,
   sort:'relevance',truncated:page+1<d.nbPages};
 if(kind==='comment'){
  return verifyHnCommentPage(d.hits,{metadata,story_id,fetch,signal,indexRetrievedAt,pagingLimited});
 }
 const results=d.hits.slice(0,limit).map(x=>{
  if(!num.test(x.objectID)||typeof x.title!=='string')throw malformed();
  return {source_id:x.objectID,source_url:hnUrl(x.objectID),title:clip(x.title,500),author:clip(x.author,128),published_at:stamp(x.created_at),
    original_language:null,original_text:html(x.story_text),text_truncated:(plain(x.story_text)?.length??0)>1600,external_url:safeUrl(x.url),reply_count:integer(x.num_comments)};
 });
 return {...metadata,coverage:'search_page',...(pagingLimited?{paging_limited:true}:{}),results};
}

async function verifyHnCommentPage(hits,{metadata,story_id,fetch,signal,indexRetrievedAt,pagingLimited}){
 const observed=new Map();
 let reads=0;
 async function item(id){
  if(!observed.has(id)){
   if(reads>=maxSearchItemReads)throw new ReaderError('verification_limit','The Firebase request budget was reached.');
   reads++;
   let raw;
   try{raw=await hnItem(id,fetch,signal);}
   catch(error){
    if(error instanceof ReaderError&&error.kind==='not_found')raw=null;
    else throw error;
   }
   if(raw!==null&&String(raw?.id)!==id)throw new ReaderError('identity_mismatch','Firebase returned a different item ID.');
   observed.set(id,raw);
  }
  return observed.get(id);
 }

 async function resolveStory(comment,story){
  const visited=new Set([String(comment.id)]);
  let current=comment;
  for(let depth=0;depth<maxStoryAncestors;depth++){
   const parent=String(current.parent??'');
   if(!num.test(parent)||visited.has(parent))throw new ReaderError('invalid_parent','Firebase returned an invalid parent chain.');
   visited.add(parent);
   current=await item(parent);
   if(!current)throw new ReaderError('ancestor_missing','Firebase did not supply an ancestor.');
   if(hnUnavailable(current))throw new ReaderError('ancestor_unavailable','Firebase marks an ancestor unavailable.');
   if(hnRootTypes.has(current.type)){
    if(parent!==story)throw new ReaderError('identity_mismatch','The Firebase thread differs from the indexed thread.');
    return current;
   }
   if(current.type!=='comment')throw new ReaderError('invalid_parent','The Firebase parent is outside the supported types.');
  }
  throw new ReaderError('ancestry_limit','The Firebase thread exceeded the ancestry depth limit.');
 }

 const results=[];
 const unavailable=[];
 const seen=new Set();
 let verification_error;
 for(const [index,hit] of hits.slice(0,metadata.limit).entries()){
  const id=hit?.objectID;
  const story=String(hit?.story_id??'');
  if(typeof id!=='string'||!num.test(id)||!num.test(story)||id===story||seen.has(id)||
     (story_id&&story!==story_id)||!Array.isArray(hit._tags)||!hit._tags.includes('comment'))continue;
  seen.add(id);
  try{
   const raw=await item(id);
   if(!raw){unavailable.push({source_id:id,reason:'missing'});continue;}
   const reason=hnUnavailable(raw);
   if(reason){unavailable.push({source_id:id,reason});continue;}
   if(raw.type!=='comment')throw new ReaderError('identity_mismatch','Firebase supplied a different item type.');
   const root=await resolveStory(raw,story);
   const comment=hnNode(raw,0);
   if(!comment.original_text?.trim()){unavailable.push({source_id:id,reason:'text_unavailable'});continue;}
   results.push({source_id:id,source_url:comment.source_url,parent_id:comment.parent_id,
     story_id:story,story_url:hnUrl(story),story_title:clip(root.title,500),
     index_rank:index+1,author:comment.author,published_at:comment.published_at,
     original_text:comment.original_text,text_truncated:comment.text_truncated});
  }catch(error){
   if(!(error instanceof ReaderError))throw error;
   unavailable.push({source_id:id,reason:error.kind});
   if(['rate_limited','upstream_denied','timeout','network_error','dns_failed','upstream_error','busy','verification_limit'].includes(error.kind)){
    verification_error={kind:error.kind,...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})};
    break;
   }
  }
 }
 const omitted_count=hits.length-results.length;
 return {...metadata,retrieved_at:new Date().toISOString(),index_retrieved_at:indexRetrievedAt,
   coverage:'comment_index_page',status:omitted_count?'partial':results.length?'ok':'empty',
   content_provider:'Hacker News Firebase API',paging_limited:pagingLimited,
   index_results:hits.length,firebase_requests:reads,omitted_count,unavailable,
   ...(verification_error?{verification_error}:{}),truncated:metadata.truncated||omitted_count>0,results};
}

const atRx=/^at:\/\/(did:(?:plc|web):[A-Za-z0-9.:%_-]+|[A-Za-z0-9.-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~:-]{1,128})$/;
const actorDid=/^did:(?:plc|web):[A-Za-z0-9.:%_-]+$/;
const actorHandle=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const invalidHandle='handle.invalid';
export const blueskyCursorLength=30;
export const blueskyQuoteCursor=/^[^\u0000-\u001f\u007f]{1,1024}$/;
const bskyProfileUrl=did=>'https://bsky.app/profile/'+did;
const postUrl=(uri)=>{const m=atRx.exec(uri);return m?'https://bsky.app/profile/'+m[1]+'/post/'+m[2]:null;};
function bskyInput(post){
 if(atRx.test(post))return post;
 const u=inputUrl(post,['bsky.app']);
 const m=/^\/profile\/([^/]+)\/post\/([^/]+)\/?$/.exec(u.pathname);
 if(!m)throw invalid();
 const uri='at://'+m[1]+'/app.bsky.feed.post/'+m[2];
 if(!atRx.test(uri))throw invalid();
 return uri;
}
function bskyPost(p,parent,depth){
 if(!atRx.test(p?.uri)||typeof p.record?.text!=='string')throw malformed();
 const langs=Array.isArray(p.record.langs)?p.record.langs.filter(s=>typeof s==='string').slice(0,3):[];
 const embed=p.embed;
 const media=(Array.isArray(embed?.images)?embed.images:Array.isArray(embed?.media?.images)?embed.media.images:[]).slice(0,4)
  .map(im=>({type:'image',source_url:safeUrl(im.fullsize),alt:clip(im.alt,500)})).filter(im=>im.source_url);
 const quote=embed?.record?.record?.uri??embed?.record?.uri??p.record.embed?.record?.record?.uri??p.record.embed?.record?.uri;
 if(safeUrl(embed?.playlist??embed?.media?.playlist))media.push({type:'video',source_url:safeUrl(embed?.playlist??embed?.media?.playlist)});
 if(safeUrl(embed?.external?.uri??embed?.media?.external?.uri))media.push({type:'external_link',source_url:safeUrl(embed?.external?.uri??embed?.media?.external?.uri)});
 return {source_id:p.uri,source_url:postUrl(p.uri),parent_id:parent??(atRx.test(p.record.reply?.parent?.uri)?p.record.reply.parent.uri:null),depth,
  author:clip(p.author?.handle,253),published_at:stamp(p.record.createdAt),original_language:langs.length===1?langs[0]:null,
  original_text:clip(p.record.text),text_truncated:p.record.text.length>1600,reply_count:integer(p.replyCount),quote_url:postUrl(quote),media,unavailable_reason:null};
}

async function resolveBlueskyPost(post,fetch,signal){
 let uri=bskyInput(post);
 const m=atRx.exec(uri);
 if(!m[1].startsWith('did:')){
   const d=await fetch(href(api,'/xrpc/com.atproto.identity.resolveHandle',{handle:m[1]}),{signal});
   uri='at://'+d?.did+'/app.bsky.feed.post/'+m[2];
   if(!/^did:(plc|web):/.test(d?.did)||!atRx.test(uri))throw malformed();
 }
 return uri;
}

export async function readBluesky({post,limit=10,depth=2},fetch=getJson){
 const signal=AbortSignal.timeout(12_000);
 const uri=await resolveBlueskyPost(post,fetch,signal);
 let d;
 try{d=await fetch(href(api,'/xrpc/app.bsky.feed.getPostThread',{uri,depth:String(depth),parentHeight:'0'}),{signal});}
 catch(e){if(e instanceof ReaderError&&e.upstreamStatus===400)
   throw new ReaderError('thread_unavailable','Bluesky rejected the thread request (post may be absent or unavailable).',400);
   throw e;}
 const type=n=>n?.$type?.split('#').at(-1);
 const root=d?.thread;
 if(type(root)==='notFoundPost')throw absent();
 if(type(root)==='blockedPost')throw new ReaderError('upstream_denied','Bluesky marked the post blocked.');
 if(root?.post?.uri!==uri)throw malformed();
 if(bskyAnonymousHidden(root.post.labels)||bskyAnonymousHidden(root.post.author?.labels)){
  throw new ReaderError('upstream_denied','Bluesky marks the post unavailable to logged-out readers.');
 }
 const item=bskyPost(root.post,null,0);
 let truncated=false;
 const comments=[],seen=new Set([uri]);
 function walk(n,parent,level){
  const rows=n.replies;
  if((n.post?.replyCount??0)>(rows?.length??0))truncated=true;
  if(!Array.isArray(rows)||!rows.length)return;
  for(const row of rows){
   if(level>depth||comments.length>=limit){truncated=true;return;}
   const rid=row?.post?.uri??row?.uri;
   if(!atRx.test(rid)||seen.has(rid)){truncated=true;continue;}
   seen.add(rid);
   if(row.post){
    if(bskyAnonymousHidden(row.post.labels)||bskyAnonymousHidden(row.post.author?.labels)){
     comments.push({source_id:rid,source_url:postUrl(rid),parent_id:parent,depth:level,original_text:null,unavailable_reason:'blocked'});
     truncated=true;
     continue;
    }
    if(row.post.record?.reply?.parent?.uri&&row.post.record.reply.parent.uri!==parent){truncated=true;continue;}
    comments.push(bskyPost(row.post,parent,level));walk(row,rid,level+1);
   } else if(['blockedPost','notFoundPost'].includes(type(row))) {
    comments.push({source_id:rid,source_url:postUrl(rid),parent_id:parent,depth:level,original_text:null,unavailable_reason:type(row)==='blockedPost'?'blocked':'not_found'});
    truncated=true;
   } else truncated=true;
  }
 }
 walk(root,uri,1);
 return {...mk('bluesky',item.source_url),item,comments,limit,depth,sort:'appview_order',next_cursor:null,coverage:'bounded_reply_tree',truncated};
}

function bskyAnonymousHidden(labels) {
 if(labels===undefined)return false;
 if(!Array.isArray(labels))throw malformed();
 return labels.some(l=>['!hide','!no-unauthenticated'].includes(l?.val)&&l.neg!==true&&
   (!l.exp||!(Date.parse(l.exp)<=Date.now())));
}

const hiddenQuoteViews=new Set([
 'app.bsky.embed.record#viewBlocked','app.bsky.embed.record#viewDetached','app.bsky.embed.record#viewNotFound',
]);

export async function readBlueskyQuotes({post,limit=5,sort='latest',cursor},fetch=getJson) {
 const signal=AbortSignal.timeout(12_000);
 const uri=await resolveBlueskyPost(post,fetch,signal);
 const target=await fetch(href(api,'/xrpc/app.bsky.feed.getPosts',{uris:uri}),{signal});
 if(!Array.isArray(target?.posts))throw malformed();
 if(!target.posts.length)throw new ReaderError('not_found','AppView did not supply the target post.');
 if(target.posts.length!==1||target.posts[0]?.uri!==uri)throw malformed();
 if(bskyAnonymousHidden(target.posts[0].labels)||bskyAnonymousHidden(target.posts[0].author?.labels)){
  throw new ReaderError('upstream_denied','Bluesky marks the target post unavailable to logged-out readers.');
 }

 const params={uri,limit:String(limit),sort,...(cursor?{cursor}:{})};
 const response=await fetch(href(api,'/xrpc/app.bsky.feed.getQuotes',params),{signal});
 if(response?.uri!==uri||!Array.isArray(response.posts)||response.posts.length>limit||
    (response.cursor!==undefined&&(typeof response.cursor!=='string'||!blueskyQuoteCursor.test(response.cursor)||
      response.cursor===cursor)))throw malformed();
 const seen=new Set([uri]);
 const quotes=[];
 const excluded={unavailable:0,invalid:0};
 for(const entry of response.posts){
  const quoted=entry?.record?.embed?.record;
  if(typeof entry?.uri!=='string'||!atRx.test(entry.uri)||seen.has(entry.uri)||
     typeof entry.record?.text!=='string'||(quoted?.record?.uri??quoted?.uri)!==uri){
   excluded.invalid++;
   continue;
  }
  seen.add(entry.uri);
  const embed=entry.embed;
  const displayed=embed?.$type==='app.bsky.embed.recordWithMedia#view'?embed.record?.record:embed?.record;
  try{
   if(bskyAnonymousHidden(entry.labels)||bskyAnonymousHidden(entry.author?.labels)||hiddenQuoteViews.has(displayed?.$type)){
    excluded.unavailable++;
    continue;
   }
   if(displayed?.$type!=='app.bsky.embed.record#viewRecord'||displayed.uri!==uri){
    excluded.invalid++;
    continue;
   }
   quotes.push({...bskyPost(entry,null,0),quote_url:postUrl(uri)});
  }catch(error){
   if(!(error instanceof ReaderError))throw error;
   excluded.invalid++;
  }
 }
 return {...mk('bluesky',postUrl(uri)),target_id:uri,sort,limit,quotes,excluded,
   status:excluded.invalid||excluded.unavailable?'partial':quotes.length?'ok':'empty',
   coverage:'one_appview_quote_page',next_cursor:response.cursor??null};
}

function bskyAuthorBadRequest(data) {
 if(data?.error==='InvalidRequest'&&data.message==='Profile not found'){
  return new ReaderError('not_found','Bluesky did not find this profile.',400);
 }
 if(['BlockedActor','BlockedByActor','AccountTakedown','AccountDeactivated'].includes(data?.error)){
  return new ReaderError('upstream_denied','Bluesky denied access to this author.',400);
 }
 if(data?.error==='InvalidCursor'){
  return new ReaderError('invalid_cursor','Bluesky rejected the feed cursor.',400);
 }
}

function validBlueskyCursor(value) {
 if(typeof value!=='string'||value.length>blueskyCursorLength||!value.endsWith('Z')||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))return false;
 const normalized=stamp(value);
 return normalized!==null&&normalized.slice(0,19)===value.slice(0,19);
}

export async function readBlueskyAuthorFeed({actor,limit=5,cursor},fetch=getJson){
 if(typeof actor!=='string'||actor.length>253||!Number.isInteger(limit)||limit<1||limit>10)throw invalid();
 const byDid=actorDid.test(actor);
 if(!byDid&&!actorHandle.test(actor))throw invalid();
 if(actor.toLowerCase()===invalidHandle){
  throw new ReaderError('invalid_input','This account has no valid handle. Use its DID.');
 }
 if(cursor!==undefined&&!validBlueskyCursor(cursor)){
  throw new ReaderError('invalid_cursor','Pass the next_cursor from a Bluesky author feed result.');
 }
 const signal=AbortSignal.timeout(12_000);
 const options={signal,mapBadRequest:bskyAuthorBadRequest};
 const profile=await fetch(href(api,'/xrpc/app.bsky.actor.getProfile',{actor}),options);
 if(typeof profile?.did!=='string'||!actorDid.test(profile.did)||
    typeof profile.handle!=='string'||!actorHandle.test(profile.handle))throw malformed();
 const {did,handle}=profile;
 if(byDid?did!==actor:handle.toLowerCase()!==actor.toLowerCase()){
  throw new ReaderError('identity_mismatch','Bluesky returned a different author.');
 }
 const denied=()=>new ReaderError('upstream_denied','Bluesky marks this author unavailable to logged-out readers.');
 if(bskyAnonymousHidden(profile.labels))throw denied();
 const data=await fetch(href(api,'/xrpc/app.bsky.feed.getAuthorFeed',{
  actor:did,limit:String(limit),filter:'posts_no_replies',includePins:'false',
  ...(cursor===undefined?{}:{cursor}),
 }),options);
 if(!Array.isArray(data?.feed)||data.feed.length>limit)throw malformed();
 const next_cursor=data.cursor??null;
 if(next_cursor!==null&&(!validBlueskyCursor(next_cursor)||next_cursor===cursor))throw malformed();
 const excluded={reposts:0,replies:0,pins:0,unavailable:0};
 const posts=[],seen=new Set();
 for(const row of data.feed){
  if(row?.reason?.$type==='app.bsky.feed.defs#reasonRepost'){excluded.reposts++;continue;}
  if(row?.reason?.$type==='app.bsky.feed.defs#reasonPin'){excluded.pins++;continue;}
  if(!row||row.reason!==undefined)throw malformed();
  const p=row.post;
  const uri=typeof p?.uri==='string'?atRx.exec(p.uri):null;
  if(!uri||!p.author||!p.record||seen.has(p.uri))throw malformed();
  if(uri[1]!==did||p.author.did!==did){
   throw new ReaderError('identity_mismatch','Bluesky returned a post by a different author.');
  }
  if(bskyAnonymousHidden(p.author.labels))throw denied();
  seen.add(p.uri);
  if(row.reply||p.record.reply){excluded.replies++;continue;}
  if(bskyAnonymousHidden(p.labels)){excluded.unavailable++;continue;}
  posts.push(bskyPost(p,null,0));
 }
 return {...mk('bluesky',bskyProfileUrl(did)),status:excluded.unavailable?'partial':posts.length?'ok':'empty',
  actor:{did,handle},posts,limit,excluded,candidates_returned:data.feed.length,posts_returned:posts.length,
  next_cursor,has_more:next_cursor!==null,coverage:'single_author_feed_page',sort:'appview_order'};
}

const skySearch = 'https://bskysearch.com';
const scheduleSkySearch = pace(30_000);

export async function searchBlueskyRss({query,limit=5}, fetch=getBytes) {
 const endpoint = href(skySearch,'/rss',{q:query});
 const signal = AbortSignal.timeout(45_000);
 const options = {signal,accept:'application/rss+xml, application/atom+xml, application/xml, text/xml'};
 const request = () => fetch(endpoint,options);
 const response = await (fetch===getBytes ? scheduleSkySearch(signal,request) : request());
 if (response.location || !response.body || !/^(?:application\/(?:rss\+xml|atom\+xml|xml)|text\/xml)(?:\s*;|$)/i.test(response.type)) {
  throw new ReaderError('invalid_upstream_response','SkySearch did not return an XML keyword feed.');
 }
 let xml;
 try { xml = new TextDecoder('utf-8',{fatal:true}).decode(response.body); } catch { throw malformed(); }
 const feed = readFeed(xml,endpoint,limit);
 const seen = new Set();
 const results = [];
 for (const entry of feed.items) {
  let uri;
  try { uri = bskyInput(entry.source_url); } catch { continue; }
  const match = atRx.exec(uri);
  if ((!actorDid.test(match[1]) && !actorHandle.test(match[1])) || match[1]===invalidHandle || seen.has(uri)) continue;
  seen.add(uri);
  results.push({source_id:uri,source_url:postUrl(uri),published_at:entry.published_at});
 }
 const omitted_count = feed.items.length-results.length;
 return {...mk('bluesky',endpoint.href),provider:'SkySearch RSS',query,limit,results,
  retrieved_at:feed.retrieved_at,coverage:'one_third_party_keyword_feed',status:feed.truncated||omitted_count?'partial':results.length?'ok':'empty',
  index_entries_observed:feed.items.length,omitted_count,truncated:feed.truncated,next_cursor:null};
}

export async function searchBlueskyActors({query,limit=5},fetch=getJson){
 const url=href(api,'/xrpc/app.bsky.actor.searchActors',{q:query,limit:String(limit)});
 const data=await fetch(url,{signal:AbortSignal.timeout(12_000)});
 if(!Array.isArray(data?.actors)||data.actors.length>limit)throw malformed();
 const results=[],seen=new Set();
 let excluded=0;
 for(const entry of data.actors){
  if(typeof entry?.did!=='string'||!actorDid.test(entry.did)||
     typeof entry.handle!=='string'||!actorHandle.test(entry.handle)||seen.has(entry.did))throw malformed();
  seen.add(entry.did);
  if(bskyAnonymousHidden(entry.labels)){excluded++;continue;}
  results.push({did:entry.did,handle:entry.handle.toLowerCase()===invalidHandle?null:entry.handle,
   display_name:clip(entry.displayName,128),source_url:bskyProfileUrl(entry.did)});
 }
 return {...mk('bluesky','https://bsky.app/search'),status:excluded?'partial':results.length?'ok':'empty',
  query,limit,results,excluded,candidates_returned:data.actors.length,identity_verified:false,
  coverage:'single_actor_search_page',sort:'appview_order'};
}
