import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getJson, pace, ReaderError, safeUrl } from './network.mjs';
import { parseDocument, DomUtils } from 'htmlparser2';

const api = 'https://api.stackexchange.com/2.3';
const provider = 'stackexchange';
const apiIdentity = {name:'Stack Exchange API',version:'2.3',url:api};
const defaultSite = 'stackoverflow';
const maxPage = 25;
const maxSearchLimit = 10;
const maxAnswerLimit = 10;
const maxCommentLimit = 5;
const maxAnswerCommentLimit = 10;
const maxExcerptChars = 1200;
const cacheTtl = 60_000;
const maxCacheEntries = 64;
const maxPendingPerMethod = 8;
const digits = /^[1-9]\d{0,15}$/;
const sitePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/i;
const hostPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i;
const validBackoff = value => Number.isSafeInteger(value) && value >= 0 && value <= 86_400 ? value : null;
const bad = () => new ReaderError('invalid_upstream_response','Stack Exchange returned an unexpected response.');
const mismatch = () => new ReaderError('identity_mismatch','Stack Exchange returned a different post or site.');
const now = () => new Date().toISOString();

const licenseUrls = new Map([
  ['CC BY-SA 2.5','https://creativecommons.org/licenses/by-sa/2.5/'],
  ['CC BY-SA 3.0','https://creativecommons.org/licenses/by-sa/3.0/'],
  ['CC BY-SA 4.0','https://creativecommons.org/licenses/by-sa/4.0/'],
]);

const errorMessages = {
  invalid_input:'Supply a Stack Exchange site, a title query, and limits within the documented bounds.',
  not_found:'Stack Exchange did not find this question.',
  upstream_denied:'Stack Exchange denied access to this request.',
  rate_limited:'Stack Exchange rate limited this request; respect its retry guidance.',
  timeout:'Stack Exchange did not respond within the time limit.',
  dns_failed:'The Stack Exchange API hostname could not be resolved.',
  network_error:'The connection to Stack Exchange failed.',
  response_too_large:'Stack Exchange exceeded the response size limit.',
  invalid_upstream_response:'Stack Exchange returned an unexpected response.',
  identity_mismatch:'Stack Exchange returned a different post or site.',
  busy:'Too many Stack Exchange requests are waiting for this method.',
  upstream_error:'Stack Exchange returned an unsuccessful response.',
};

const clients = new WeakMap();

function siteHost(site) {
  const known = {
    stackoverflow:'stackoverflow.com',
    mathoverflow:'mathoverflow.net',
    serverfault:'serverfault.com',
    superuser:'superuser.com',
    askubuntu:'askubuntu.com',
    stackapps:'stackapps.com',
  };
  if (known[site]) return known[site];
  if (site.startsWith('meta.')) return 'meta.' + siteHost(site.slice(5));
  if (site.endsWith('.stackoverflow')) return site + '.com';
  if (site.endsWith('.stackexchange')) return site + '.com';
  if (site.endsWith('.meta')) return site + '.stackexchange.com';
  if (site.includes('.')) return site;
  return site + '.stackexchange.com';
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
  return text ? text.slice(0,max).toWellFormed() : null;
}

function decodeMetadata(value){
  return typeof value==='string'?DomUtils.textContent(parseDocument(value)):null;
}

function excerptText(value){
  const markup=value.replace(/<br\b[^>]*>/gi,'\n').replace(/<\/(?:p|pre|li|blockquote|h[1-6])\s*>/gi,'$&\n\n');
  const document=parseDocument(markup);
  for(const element of DomUtils.findAll(node=>node.name==='script'||node.name==='style',document.children)){
    DomUtils.removeElement(element);
  }
  return DomUtils.textContent(document).replace(/\r\n?/g,'\n')
    .replace(/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f]/g,'').replace(/^\n+|\n+$/g,'');
}

function positiveId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && digits.test(value) ? value : null;
}

function epoch(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000) return null;
  return new Date(value * 1000).toISOString();
}

function integer(value, {negative=false}={}) {
  return Number.isSafeInteger(value) && (negative || value >= 0) ? value : null;
}

function responseWrapper(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.hasOwn(data,'error_id') || !Array.isArray(data.items) ||
      data.items.some(item=>!item || typeof item !== 'object' || Array.isArray(item)) ||
      typeof data.has_more !== 'boolean' || !Number.isSafeInteger(data.quota_remaining) || data.quota_remaining < 0 ||
      (data.backoff !== undefined && validBackoff(data.backoff) === null) ||
      (data.page !== undefined && (!Number.isSafeInteger(data.page) || data.page < 1)) ||
      (data.page_size !== undefined && (!Number.isSafeInteger(data.page_size) || data.page_size < 0))) throw bad();
  return data;
}

function publicSnapshot(data, kind) {
  const fields = kind==='answer'
    ? ['answer_id','question_id','score','is_accepted','content_license','creation_date','last_activity_date']
    : kind==='comment'
      ? ['comment_id','post_id','score','content_license','creation_date']
      : ['question_id','title','link','score','answer_count','accepted_answer_id','is_answered','content_license','creation_date','last_activity_date','tags'];
  const items = data.items.map(item=>{
    const copy = {};
    for (const field of fields) if (Object.hasOwn(item,field)) copy[field] = item[field];
    const unverifiedRevision=kind==='comment'?item.edited!==false:
      Object.hasOwn(item,'last_edit_date')||Object.hasOwn(item,'community_owned_date');
    if(kind!=='search'&&unverifiedRevision)copy.unverified_revision=true;
    if(kind!=='search'&&!unverifiedRevision&&typeof item.body==='string'){
      const text=excerptText(item.body);
      copy.body_excerpt=/\S/u.test(text)?text.slice(0,maxExcerptChars).toWellFormed():null;
      copy.body_truncated=text.length>maxExcerptChars;
    }
    if (Object.hasOwn(item,'owner')) {
      const owner = item.owner;
      copy.owner = owner && typeof owner === 'object' && !Array.isArray(owner)
        ? Object.fromEntries(['display_name','link'].filter(k=>Object.hasOwn(owner,k)).map(k=>[k,owner[k]]))
        : owner;
    }
    return copy;
  });
  return {items,has_more:data.has_more,quota_remaining:data.quota_remaining,
    ...(data.backoff === undefined ? {} : {backoff:data.backoff}),
    ...(data.page === undefined ? {} : {page:data.page}),
    ...(data.page_size === undefined ? {} : {page_size:data.page_size})};
}

function mapApiError(data) {
  const name = typeof data?.error_name === 'string' ? data.error_name : '';
  let error;
  if (name === 'bad_parameter') error = new ReaderError('invalid_input',errorMessages.invalid_input,400);
  else if (name === 'access_token_required' || name === 'access_denied' || name === 'key_required') {
    error = new ReaderError('upstream_denied',errorMessages.upstream_denied,400);
  } else if (name === 'throttle_violation') {
    error = new ReaderError('rate_limited',errorMessages.rate_limited,400);
  } else if (name === 'temporarily_unavailable') {
    error = new ReaderError('upstream_error',errorMessages.upstream_error,400);
  } else {
    error = new ReaderError('upstream_error',errorMessages.upstream_error,400);
  }
  const backoff = validBackoff(data?.backoff);
  if (backoff !== null) {
    error.backoff = backoff;
    if (name === 'throttle_violation') error.rateLimitScope = 'method';
  }
  if (Number.isSafeInteger(data?.error_id)) error.apiErrorId = data.error_id;
  return error;
}

function retryAfterSeconds(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text),86_400);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0,Math.min(86_400,Math.ceil((at-Date.now())/1000))) : null;
}

function stateFor(fetcher) {
  let state = clients.get(fetcher);
  if (!state) {
    state = {tails:new Map(),pending:new Map(),cooldown:new Map(),cache:new Map(),dispatch:pace(100)};
    clients.set(fetcher,state);
  }
  return state;
}

function cached(state,key) {
  const entry = state.cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    state.cache.delete(key);
    return null;
  }
  state.cache.delete(key);
  state.cache.set(key,entry);
  return {...entry,cached:true};
}

function putCache(state,key,entry) {
  state.cache.delete(key);
  state.cache.set(key,{...entry,expiresAt:Date.now()+cacheTtl});
  while (state.cache.size > maxCacheEntries) state.cache.delete(state.cache.keys().next().value);
}

async function requestApi(method,url,kind,signal,fetcher) {
  signal.throwIfAborted();
  const state = stateFor(fetcher);
  const key = createHash('sha256').update(url.href).digest('hex');
  const hit = cached(state,key);
  if (hit) return hit;

  const pending = state.pending.get(method) ?? 0;
  if (pending >= maxPendingPerMethod) throw new ReaderError('busy',errorMessages.busy);
  state.pending.set(method,pending+1);
  const previous = state.tails.get(method) ?? Promise.resolve();
  const task = previous.then(async()=>{
    signal.throwIfAborted();
    const waitingHit = cached(state,key);
    if (waitingHit) return waitingHit;
    while ((state.cooldown.get(method) ?? 0) > performance.now()) {
      await delay(Math.ceil(state.cooldown.get(method)-performance.now()),undefined,{signal});
      signal.throwIfAborted();
    }
    try {
      const raw = await state.dispatch(signal,()=>fetcher(url,{signal,mapBadRequest:mapApiError,decompress:true}));
      const data = responseWrapper(raw);
      const projected = publicSnapshot(data,kind);
      if (data.backoff !== undefined) state.cooldown.set(method,Math.max(state.cooldown.get(method) ?? 0,performance.now()+data.backoff*1000));
      const entry = {data:projected,retrieved_at:now(),cached:false};
      putCache(state,key,entry);
      return entry;
    } catch (error) {
      const backoff = validBackoff(error?.backoff) ?? retryAfterSeconds(error?.retryAfter);
      if (backoff !== null) state.cooldown.set(method,Math.max(state.cooldown.get(method) ?? 0,performance.now()+backoff*1000));
      throw error;
    }
  }).finally(()=>{
    const remaining = (state.pending.get(method) ?? 1)-1;
    if (remaining) state.pending.set(method,remaining);
    else state.pending.delete(method);
  });
  state.tails.set(method,task.catch(()=>{}));
  return task;
}

function validSite(value) {
  if (typeof value !== 'string' || value.length > 100 || !sitePattern.test(value)) return null;
  const normalized = value.toLowerCase();
  const host = siteHost(normalized);
  return hostPattern.test(host) ? {site:normalized,host} : null;
}

function publicLink(value,host,pathPattern) {
  const href = safeUrl(value);
  if (!href) return null;
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.hostname !== host || url.port || url.username || url.password || url.search || !pathPattern.test(url.pathname)) return null;
  return url.href;
}

function author(value,host) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const displayName = cleanText(decodeMetadata(value.display_name),200);
  const profileUrl = publicLink(value.link,host,/^\/users\/[1-9]\d{0,15}(?:\/[^/]+)?\/?$/);
  if (!displayName || /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(displayName) || !profileUrl) return null;
  return {display_name:displayName,profile_url:profileUrl};
}

function license(value) {
  const contentLicense = cleanText(value,80);
  return {content_license:contentLicense,license_url:contentLicense ? licenseUrls.get(contentLicense) ?? null : null};
}

function attribution(postUrl,postAuthor,postLicense,revisionHistoryUrl) {
  return {network:'Stack Exchange Network',post_url:postUrl,
    author_name:postAuthor?.display_name ?? null,author_url:postAuthor?.profile_url ?? null,
    content_license:postLicense.content_license,license_url:postLicense.license_url,
    ...(revisionHistoryUrl?{revision_history_url:revisionHistoryUrl}:{})};
}

function licensedExcerpt(item,postAuthor,postLicense,missing){
  if(!item.body_excerpt||!postAuthor?.display_name||!postAuthor.profile_url||!postLicense.license_url){
    missing.push(item.unverified_revision?'excerpt_revision_attribution':'licensed_excerpt');
    return {body_excerpt:null,body_truncated:false};
  }
  return {body_excerpt:item.body_excerpt,body_truncated:item.body_truncated===true};
}

function mapQuestion(item,host,{includeBody=false}={}) {
  const id = positiveId(item.question_id);
  if (!id) throw bad();
  const missing = [];
  const fullTitle = cleanText(decodeMetadata(item.title),Infinity);
  const title = fullTitle?.slice(0,500).toWellFormed()??null;
  if (!title) missing.push('title');
  const postUrl = publicLink(item.link,host,new RegExp('^/questions/'+id+'(?:/[^/]*)?/?$'));
  if (!postUrl) throw mismatch();
  const score = integer(item.score,{negative:true});
  if (score === null) missing.push('score');
  const answerCount = integer(item.answer_count);
  if (answerCount === null) missing.push('answer_count');
  const isAnswered = typeof item.is_answered === 'boolean' ? item.is_answered : null;
  if (isAnswered === null) missing.push('is_answered');
  const createdAt = epoch(item.creation_date);
  if (!createdAt) missing.push('creation_date');
  const activityAt = epoch(item.last_activity_date);
  if (!activityAt) missing.push('last_activity_date');
  const tags = Array.isArray(item.tags) ? item.tags.slice(0,10).map(tag=>cleanText(tag,100)).filter(Boolean) : null;
  if (!tags) missing.push('tags');
  const acceptedId = item.accepted_answer_id == null ? null : positiveId(item.accepted_answer_id);
  if (item.accepted_answer_id != null && !acceptedId) throw bad();
  const postAuthor = author(item.owner,host);
  if (!postAuthor) missing.push('attribution.author');
  const postLicense = license(item.content_license);
  if (!postLicense.content_license) missing.push('content_license');
  else if (!postLicense.license_url) missing.push('license_url');
  const excerpt=includeBody?licensedExcerpt(item,postAuthor,postLicense,missing):{};
  return {item:{post_type:'question',post_id:id,source_url:postUrl,title,title_truncated:(fullTitle?.length??0)>500,
    score,answer_count:answerCount,is_answered:isAnswered,accepted_answer_id:acceptedId,tags,...excerpt,
    created_at:createdAt,last_activity_at:activityAt,
    attribution:attribution(postUrl,postAuthor,postLicense,`https://${host}/posts/${id}/revisions`),missing_fields:missing},missing_fields:missing};
}

function mapAnswer(item,questionId,host) {
  const id = positiveId(item.answer_id);
  if (!id || positiveId(item.question_id) !== questionId) throw mismatch();
  const missing = [];
  const postUrl = `https://${host}/a/${id}`;
  const score = integer(item.score,{negative:true});
  if (score === null) missing.push('score');
  const accepted = typeof item.is_accepted === 'boolean' ? item.is_accepted : null;
  if (accepted === null) missing.push('is_accepted');
  const createdAt = epoch(item.creation_date);
  if (!createdAt) missing.push('creation_date');
  const activityAt = epoch(item.last_activity_date);
  if (!activityAt) missing.push('last_activity_date');
  const postAuthor = author(item.owner,host);
  if (!postAuthor) missing.push('attribution.author');
  const postLicense = license(item.content_license);
  if (!postLicense.content_license) missing.push('content_license');
  else if (!postLicense.license_url) missing.push('license_url');
  const excerpt=licensedExcerpt(item,postAuthor,postLicense,missing);
  return {post_type:'answer',post_id:id,question_id:questionId,source_url:postUrl,score,is_accepted:accepted,...excerpt,
    created_at:createdAt,last_activity_at:activityAt,
    attribution:attribution(postUrl,postAuthor,postLicense,`https://${host}/posts/${id}/revisions`),missing_fields:missing};
}

function mapComment(item,parentPostId,questionUrl,host,questionId=parentPostId){
  const id=positiveId(item.comment_id);
  if(!id||positiveId(item.post_id)!==parentPostId)throw mismatch();
  const answer=parentPostId!==questionId;
  const permalink=new URL(answer?'/posts/comments/'+id:questionUrl,questionUrl);
  if(!answer)permalink.hash='comment'+id+'_'+parentPostId;
  const missing=[];
  const postAuthor=author(item.owner,host);
  const postLicense=license(item.content_license);
  const excerpt=licensedExcerpt(item,postAuthor,postLicense,missing);
  const date=epoch(item.creation_date);
  if(!date)missing.push('creation_date');
  return {post_type:'comment',post_id:id,question_id:questionId,...(answer?{answer_id:parentPostId}:{}),source_url:permalink.href,
    created_at:date,score:integer(item.score,{negative:true}),...excerpt,
    attribution:attribution(permalink.href,postAuthor,postLicense),missing_fields:missing};
}

function errorKind(error) {
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return 'timeout';
  return Object.hasOwn(errorMessages,error?.kind) ? error.kind : 'upstream_error';
}

function errorPayload(error) {
  const kind = errorKind(error);
  const backoff = validBackoff(error?.backoff);
  const retryAfter = retryAfterSeconds(error?.retryAfter);
  return {error:{kind,message:errorMessages[kind],...(Number.isSafeInteger(error?.upstreamStatus)?{upstream_status:error.upstreamStatus}:{})},
    api_backoff_seconds:backoff,retry_after_seconds:retryAfter};
}

function invalidPayload(error,site,operation) {
  return {status:'error',provider,api:apiIdentity,site,operation,retrieved_at:now(),
    completeness:{status:'unavailable'},...errorPayload(error)};
}

function searchInput(args) {
  const site = validSite(args?.site ?? defaultSite);
  const query = typeof args?.query === 'string' ? args.query.trim() : '';
  const page = args?.page ?? 1;
  const limit = args?.limit ?? 5;
  if (!site || query.length < 2 || query.length > 200 || /[\u0000-\u001f\u007f]/.test(query) ||
      !Number.isSafeInteger(page) || page < 1 || page > maxPage ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > maxSearchLimit) return null;
  return {site,query,page,limit};
}

export async function searchStackExchangeQuestions(args={},fetcher=getJson) {
  const input = searchInput(args);
  if (!input || typeof fetcher !== 'function') return invalidPayload(new ReaderError('invalid_input',errorMessages.invalid_input),
    validSite(args?.site ?? defaultSite)?.site ?? defaultSite,'search/advanced');
  const {site,query,page,limit} = input;
  const url = new URL(api+'/search/advanced');
  url.search = new URLSearchParams({site:site.site,title:query,order:'desc',sort:'relevance',page:String(page),pagesize:String(limit),filter:'default'}).toString();
  const signal = args.signal ?? AbortSignal.timeout(15_000);
  try {
    const response = await requestApi('search/advanced',url,'search',signal,fetcher);
    const data = response.data;
    if ((data.page !== undefined && data.page !== page) || (data.page_size !== undefined && data.page_size !== limit) ||
        data.items.length > limit || (data.has_more && data.items.length === 0)) throw bad();
    const mapped = data.items.map(item=>mapQuestion(item,site.host));
    const missingCount = mapped.reduce((n,row)=>n+row.missing_fields.length,0);
    const truncated = data.has_more;
    const complete = !truncated && missingCount === 0;
    const status = !mapped.length ? 'empty' : complete ? 'ok' : 'partial';
    return {status,provider,api:apiIdentity,site:site.site,source_label:'Stack Exchange Network',operation:'search/advanced',
      page,limit,next_page:truncated&&page<maxPage?page+1:null,has_more:data.has_more,truncated,
      returned_count:mapped.length,missing_field_count:missingCount,completeness:{status:!mapped.length?'empty':complete?'complete':'partial',
        page_complete:!truncated,all_returned_posts_attributed:missingCount===0},
      api_backoff_seconds:data.backoff??null,quota_remaining:data.quota_remaining,cache_hit:response.cached,
      retrieved_at:response.retrieved_at,questions:mapped.map(row=>row.item)};
  } catch (error) {
    return {...invalidPayload(error,site.site,'search/advanced'),source_label:'Stack Exchange Network',
      completeness:{status:'unavailable',returned_count:0},cache_hit:false};
  }
}

function decodeAnswerCommentCursor(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  let cursor;
  try {
    const raw = Buffer.from(value,'base64url');
    if (raw.toString('base64url') !== value) return null;
    cursor = JSON.parse(raw.toString('utf8'));
  } catch { return null; }
  if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) ||
      Object.keys(cursor).sort().join(',') !== 'answer_comment_limit,answer_ids,answer_limit,answer_page,next_page,question_id,site,version' ||
      cursor.version !== 1) return null;
  const site = validSite(cursor.site);
  const questionId = positiveId(cursor.question_id);
  if (!site || site.site !== cursor.site || typeof cursor.question_id !== 'string' || questionId !== cursor.question_id ||
      !Number.isSafeInteger(cursor.answer_page) || cursor.answer_page < 1 || cursor.answer_page > maxPage ||
      !Number.isSafeInteger(cursor.answer_limit) || cursor.answer_limit < 1 || cursor.answer_limit > maxAnswerLimit ||
      !Number.isSafeInteger(cursor.answer_comment_limit) || cursor.answer_comment_limit < 1 || cursor.answer_comment_limit > maxAnswerCommentLimit ||
      !Number.isSafeInteger(cursor.next_page) || cursor.next_page < 2 || cursor.next_page > maxPage ||
      !Array.isArray(cursor.answer_ids) || cursor.answer_ids.length < 1 || cursor.answer_ids.length > cursor.answer_limit ||
      cursor.answer_ids.some(id => typeof id !== 'string' || positiveId(id) !== id) ||
      new Set(cursor.answer_ids).size !== cursor.answer_ids.length) return null;
  return {site:site.site,questionId,answerPage:cursor.answer_page,answerLimit:cursor.answer_limit,
    answerCommentLimit:cursor.answer_comment_limit,answerIds:cursor.answer_ids,nextPage:cursor.next_page};
}

function encodeAnswerCommentCursor({site,questionId,answerPage,answerLimit,answerCommentLimit,answerIds,nextPage}) {
  return Buffer.from(JSON.stringify({version:1,site,question_id:questionId,answer_page:answerPage,
    answer_limit:answerLimit,answer_comment_limit:answerCommentLimit,answer_ids:answerIds,next_page:nextPage})).toString('base64url');
}

function detailInput(args) {
  const answerCommentCursor = args?.answer_comment_cursor === undefined
    ? null : decodeAnswerCommentCursor(args.answer_comment_cursor);
  const site = validSite(args?.site ?? defaultSite);
  const questionId = positiveId(args?.question_id);
  const answerLimit = args?.answer_limit ?? 10;
  const answerPage = args?.answer_page ?? 1;
  const commentLimit = args?.comment_limit ?? 0;
  const answerCommentLimit = args?.answer_comment_limit ?? 0;
  if ((args?.answer_comment_cursor !== undefined && !answerCommentCursor) || !site || !questionId || !Number.isSafeInteger(answerLimit) || answerLimit < 1 || answerLimit > maxAnswerLimit ||
      !Number.isSafeInteger(answerPage) || answerPage < 1 || answerPage > maxPage ||
      !Number.isSafeInteger(commentLimit) || commentLimit < 0 || commentLimit > maxCommentLimit ||
      !Number.isSafeInteger(answerCommentLimit) || answerCommentLimit < 0 || answerCommentLimit > maxAnswerCommentLimit ||
      (answerCommentCursor && (site.site !== answerCommentCursor.site || questionId !== answerCommentCursor.questionId ||
        answerPage !== answerCommentCursor.answerPage || answerLimit !== answerCommentCursor.answerLimit ||
        answerCommentLimit !== answerCommentCursor.answerCommentLimit))) return null;
  return {site,questionId,answerLimit,answerPage,commentLimit,answerCommentLimit,answerCommentCursor,
    answerCommentPage:answerCommentCursor?.nextPage ?? 1};
}

function partError(error) {
  return {status:'error',completeness:'unavailable',...errorPayload(error)};
}

export async function readStackExchangeQuestion(args={},fetcher=getJson) {
  const input = detailInput(args);
  if (!input || typeof fetcher !== 'function') return invalidPayload(new ReaderError('invalid_input',errorMessages.invalid_input),
    validSite(args?.site ?? defaultSite)?.site ?? defaultSite,'questions/{id}');
  const {site,questionId,answerLimit,answerPage,commentLimit,answerCommentLimit,answerCommentCursor,answerCommentPage} = input;
  const signal = args.signal ?? AbortSignal.timeout(15_000);
  const questionUrl = new URL(api+'/questions/'+questionId);
  questionUrl.search = new URLSearchParams({site:site.site,pagesize:'1',filter:'withbody'}).toString();
  let questionResponse;
  let question;
  try {
    questionResponse = await requestApi('questions/{ids}',questionUrl,'question',signal,fetcher);
    const data = questionResponse.data;
    if ((data.page !== undefined && data.page !== 1) || (data.page_size !== undefined && data.page_size !== 1) || data.items.length > 1) throw bad();
    if (!data.items.length) throw new ReaderError('not_found',errorMessages.not_found,404);
    const mapped = mapQuestion(data.items[0],site.host,{includeBody:true});
    if (mapped.item.post_id !== questionId) throw mismatch();
    question = {status:mapped.missing_fields.length?'partial':'ok',completeness:mapped.missing_fields.length?'partial':'complete',
      item:mapped.item,missing_fields:mapped.missing_fields,api_backoff_seconds:data.backoff??null,
      quota_remaining:data.quota_remaining,cache_hit:questionResponse.cached,retrieved_at:questionResponse.retrieved_at};
  } catch (error) {
    const failed = partError(error);
    return {status:'error',provider,api:apiIdentity,site:site.site,source_label:'Stack Exchange Network',operation:'questions/{id}',
      retrieved_at:now(),error:failed.error,question:{...failed,item:null,missing_fields:[],cache_hit:false},
      answers:{status:'not_requested',completeness:'not_requested',items:[],returned_count:0,has_more:null,next_page:null},
      completeness:{question:'unavailable',answers:'not_requested'}};
  }

  const answersUrl = new URL(api+'/questions/'+questionId+'/answers');
  answersUrl.search = new URLSearchParams({site:site.site,order:'desc',sort:'votes',page:String(answerPage),pagesize:String(answerLimit),filter:'withbody'}).toString();
  let answers;
  try {
    const response = await requestApi('questions/{ids}/answers',answersUrl,'answer',signal,fetcher);
    const data = response.data;
    if ((data.page !== undefined && data.page !== answerPage) || (data.page_size !== undefined && data.page_size !== answerLimit) ||
        data.items.length > answerLimit || (data.has_more && data.items.length === 0)) throw bad();
    const items = data.items.map(item=>mapAnswer(item,questionId,site.host));
    const missingCount = items.reduce((n,item)=>n+item.missing_fields.length,0);
    const complete = !data.has_more && missingCount === 0;
    answers = {status:!items.length&&!data.has_more?'empty':complete?'ok':'partial',
      completeness:!items.length&&!data.has_more?'empty':complete?'complete':'partial',items,
      returned_count:items.length,page:answerPage,limit:answerLimit,has_more:data.has_more,
      next_page:data.has_more&&answerPage<maxPage?answerPage+1:null,paging_limited:data.has_more&&answerPage===maxPage,
      truncated:data.has_more,missing_field_count:missingCount,
      accepted_answer_included:question.item.accepted_answer_id===null?null:items.some(item=>item.post_id===question.item.accepted_answer_id),
      api_backoff_seconds:data.backoff??null,quota_remaining:data.quota_remaining,cache_hit:response.cached,retrieved_at:response.retrieved_at};
  } catch (error) {
    answers = { ...partError(error),items:[],returned_count:0,limit:answerLimit,has_more:null,next_page:null,
      truncated:null,missing_field_count:null,accepted_answer_included:null,cache_hit:false };
  }
  let comments={status:'not_requested',completeness:'not_requested',items:[],returned_count:0};
  if(commentLimit&&answers.error?.kind!=='rate_limited'){
    try{
      const url=new URL(api+'/questions/'+questionId+'/comments');
      url.search=new URLSearchParams({site:site.site,sort:'creation',order:'desc',pagesize:String(commentLimit),filter:'withbody'});
      const response=await requestApi('questions/{ids}/comments',url,'comment',signal,fetcher);
      const data=response.data;
      if((data.page!==undefined&&data.page!==1)||(data.page_size!==undefined&&data.page_size!==commentLimit)||
         data.items.length>commentLimit||(data.has_more&&!data.items.length))throw bad();
      const items=data.items.map(item=>mapComment(item,questionId,question.item.source_url,site.host));
      const missing=items.some(item=>item.missing_fields.length);
      const status=!items.length?'empty':data.has_more||missing?'partial':'ok';
      comments={status,completeness:status==='ok'?'complete':status,items,returned_count:items.length,
        has_more:data.has_more,api_backoff_seconds:data.backoff??null,quota_remaining:data.quota_remaining,
        cache_hit:response.cached,retrieved_at:response.retrieved_at};
    }catch(error){
      comments={...partError(error),items:[],returned_count:0};
    }
  }else if(commentLimit){
    comments.reason='provider_rate_limited';
  }
  let answerComments;
  if(answerCommentLimit){
    const answerIds=[...new Set(answers.items.map(item=>item.post_id))];
    if(answers.error){
      answerComments={status:'not_requested',completeness:'not_requested',reason:'answers_unavailable',
        items:[],returned_count:0,answer_ids:[]};
    }else if(answerCommentCursor && (answerIds.length !== answerCommentCursor.answerIds.length ||
      answerIds.some((id,index)=>id!==answerCommentCursor.answerIds[index]))){
      answerComments={...partError(mismatch()),items:[],returned_count:0,answer_ids:answerIds,
        limit:answerCommentLimit,page:answerCommentPage,has_more:null,truncated:null,next_page:null,next_cursor:null,
        paging_limited:false,cache_hit:false};
    }else if(!answerIds.length){
      answerComments={status:'empty',completeness:'empty',reason:'no_returned_answers',
        items:[],returned_count:0,answer_ids:[],limit:answerCommentLimit,has_more:false,truncated:false};
    }else{
      try{
        const url=new URL(api+'/answers/'+answerIds.join(';')+'/comments');
        url.search=new URLSearchParams({site:site.site,sort:'creation',order:'desc',page:String(answerCommentPage),
          pagesize:String(answerCommentLimit),filter:'withbody'});
        const response=await requestApi('answers/{ids}/comments',url,'comment',signal,fetcher);
        const data=response.data;
        if((data.page!==undefined&&data.page!==answerCommentPage)||(data.page_size!==undefined&&data.page_size!==answerCommentLimit)||
           data.items.length>answerCommentLimit||(data.has_more&&!data.items.length))throw bad();
        const requestedIds=new Set(answerIds);
        const items=data.items.map(item=>{
          const answerId=positiveId(item.post_id);
          if(!requestedIds.has(answerId))throw mismatch();
          return mapComment(item,answerId,question.item.source_url,site.host,questionId);
        });
        const missing=items.some(item=>item.missing_fields.length);
        const nextPage=data.has_more&&answerCommentPage<maxPage?answerCommentPage+1:null;
        const status=answerCommentPage===1&&!items.length?'empty':
          answerCommentPage===1&&!data.has_more&&!missing?'ok':'partial';
        answerComments={status,completeness:status==='ok'?'complete':status,items,returned_count:items.length,
          answer_ids:answerIds,limit:answerCommentLimit,page:answerCommentPage,page_complete:!data.has_more,
          has_more:data.has_more,truncated:data.has_more,next_page:nextPage,
          next_cursor:nextPage===null?null:encodeAnswerCommentCursor({site:site.site,questionId,answerPage,answerLimit,
            answerCommentLimit,answerIds,nextPage}),paging_limited:data.has_more&&answerCommentPage===maxPage,
          api_backoff_seconds:data.backoff??null,quota_remaining:data.quota_remaining,
          cache_hit:response.cached,retrieved_at:response.retrieved_at};
      }catch(error){
        answerComments={...partError(error),items:[],returned_count:0,answer_ids:answerIds,
          limit:answerCommentLimit,page:answerCommentPage,page_complete:null,has_more:null,truncated:null,
          next_page:null,next_cursor:null,paging_limited:false,cache_hit:false};
      }
    }
  }
  const questionComplete=question.completeness==='complete';
  const answerComplete=answers.completeness==='complete'||answers.completeness==='empty';
  const commentComplete=['complete','empty','not_requested'].includes(comments.completeness);
  const answerCommentComplete=!answerCommentLimit||['complete','empty','not_requested'].includes(answerComments.completeness);
  const result={status:questionComplete&&answerComplete&&commentComplete&&answerCommentComplete?'ok':'partial',provider,api:apiIdentity,
    site:site.site,source_label:'Stack Exchange Network',operation:'questions/{id}+context',source_url:question.item.source_url,
    question,answers,comments,completeness:{question:question.completeness,answers:answers.completeness,comments:comments.completeness},
    retrieved_at:now()};
  if(answerCommentLimit){
    result.answer_comments=answerComments;
    result.completeness.answer_comments=answerComments.completeness;
  }
  return result;
}
