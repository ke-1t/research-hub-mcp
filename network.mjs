import { setTimeout as delay } from 'node:timers/promises';
import { debuglog } from 'node:util';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { gunzipSync, inflateSync } from 'node:zlib';
import ipaddr from 'ipaddr.js';

export class ReaderError extends Error {
  constructor(kind, message, upstreamStatus) {
    super(message);
    this.kind = kind;
    if (upstreamStatus) this.upstreamStatus = upstreamStatus;
  }
}

const providerDebugNamespaces=['http','https','fetch','undici'];
const providerDebugLoggers=providerDebugNamespaces.map(name=>debuglog(name));

export function providerDebugLoggingEnabled(env=process.env) {
  if(providerDebugLoggers.some(logger=>logger.enabled))return true;
  return [env.NODE_DEBUG,env.NODE_DEBUG_NATIVE].some(value=>
    typeof value==='string'&&value.toLowerCase().split(/[\s,]+/).some(namespace=>
      namespace==='*'||namespace==='all'||providerDebugNamespaces.includes(namespace)));
}
export function assertYouTubeKeyTransportSafe() {
  if(providerDebugLoggingEnabled()){
    throw new ReaderError('invalid_configuration','YouTube search is disabled while HTTP debug logging is enabled.');
  }
}

export function pace(interval, {waitAfterRequest=false,honorRateLimits=true}={}) {
  let tail=Promise.resolve(),nextAt=0,blockedUntil=0,blockedStatus,pending=0;
  return async (signal,request)=>{
    const deadlineExpired=()=>signal.aborted&&signal.reason?.name==='TimeoutError';
    if(deadlineExpired())throw timeoutError();
    signal.throwIfAborted();
    if(pending>=8)throw new ReaderError('busy','Too many requests are waiting for this provider.');
    pending++;
    let cancelWait;
    const canceled = new Promise((_,reject)=>{
      cancelWait = ()=>reject(signal.reason);
      signal.addEventListener('abort',cancelWait,{once:true});
    });
    const task=tail.then(async()=>{
      signal.removeEventListener('abort',cancelWait);
      signal.throwIfAborted();
      if(Date.now()<blockedUntil)throw new ReaderError('rate_limited','The provider is in a cooldown after an earlier rate limit.',blockedStatus);
      while(nextAt>performance.now())await delay(Math.ceil(nextAt-performance.now()),undefined,{signal});
      if(!waitAfterRequest)nextAt=performance.now()+interval;
      try{return await request();}
      catch(error){
        if(honorRateLimits&&error instanceof ReaderError&&error.kind==='rate_limited'&&error.rateLimitScope!=='method'){
          const header=String(error.retryAfter??'');
          const now=Date.now();
          const retryAt=/^\d+$/.test(header)?now+Number(header)*1000:Date.parse(header);
          const usable=Number.isFinite(new Date(retryAt).getTime());
          blockedUntil=usable?Math.max(now+1000,retryAt):now+60_000;
          blockedStatus=error.upstreamStatus;
        }
        throw error;
      }finally{
        if(waitAfterRequest)nextAt=performance.now()+interval;
      }
    });
    // A canceled caller returns immediately, but its slot remains bounded until the queue reaches it.
    tail=task.catch(()=>{}).finally(()=>{pending--;});
    try{return await Promise.race([task,canceled]);}
    catch(error){
      if(deadlineExpired())throw timeoutError();
      throw error;
    }
  };
}

const nonPublicHosts = ['localhost','local','internal','lan','home','test','invalid','onion'];
const userSelectedHostRestrictions = [...nonPublicHosts,
  'reddit.com','redd.it','redditmedia.com','redditstatic.com','redditinc.com',
  'youtube.com','youtu.be','youtube-nocookie.com','googlevideo.com','ytimg.com',
  'x.com','twitter.com','t.co','fixupx.com','fxtwitter.com','vxtwitter.com',
  'r.jina.ai','s.jina.ai'];
const secretKey = /^(?:access[-_]?token|api[-_]?key|auth(?:orization)?|bearer|cookie|jwt|password|session(?:id)?|sig(?:nature)?|token|x-amz-.+|x-goog-(?:credential|signature)|googleaccessid|awsaccesskeyid)$/i;
const hostnameRe = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const unsafe = () => new ReaderError('unsafe_url','Use a public HTTPS URL without credentials or a custom port.');

function checkedHttpsUrl(value, restrictedHosts) {
  if (typeof value === 'string' && (value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/.test(value) || !/^https:\/\//i.test(value))) throw unsafe();
  if (typeof value !== 'string' && !(value instanceof URL)) throw unsafe();
  let url;
  try { url = new URL(value); } catch { throw unsafe(); }
  const hostname = url.hostname.replace(/\.$/,'');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || hostname !== url.hostname ||
      !hostnameRe.test(hostname) || restrictedHosts.some(h => hostname === h || hostname.endsWith('.'+h)) ||
      [...url.searchParams.keys()].some(k => secretKey.test(k))) throw unsafe();
  url.hash = '';
  return url;
}

export function publicUrl(value) {
  if (typeof value !== 'string') throw unsafe();
  return checkedHttpsUrl(value, userSelectedHostRestrictions);
}

export function safeUrl(value, base) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;
  try {
    const url = new URL(value,base);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        [...url.searchParams.keys()].some(k => secretKey.test(k))) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

const global6 = ipaddr.parseCIDR('2000::/3');
const otherSpecial6 = ['2001::/23','3fff::/20','2002::/16'].map(c=>ipaddr.parseCIDR(c));
export function publicAddress(address) {
  try {
    const ip = ipaddr.parse(address);
    return ip.range() === 'unicast' && (ip.kind() === 'ipv4' ||
      (ip.match(global6) && !otherSpecial6.some(cidr=>ip.match(cidr))));
  } catch { return false; }
}

const timeoutError = () => new ReaderError('timeout','The source did not respond within the time limit.');
export async function publicDns(url, signal, resolve = lookup) {
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(timeoutError());
    signal.addEventListener('abort',cancel,{once:true});
  });
  let addresses;
  try {
    addresses = await Promise.race([resolve(url.hostname,{all:true}), aborted]);
  } catch (e) {
    if (e instanceof ReaderError) throw e;
    throw new ReaderError('dns_failed','The source hostname could not be resolved.');
  } finally { signal.removeEventListener('abort',cancel); }
  if (!addresses.length || addresses.some(r=> !publicAddress(r.address))) throw unsafe();
  return addresses.find(r=>r.family === 4) ?? addresses[0];
}

const githubApiOrigin='https://api.github.com';
const githubRateHeader=headers=>headers['x-ratelimit-remaining']==='0'||Boolean(headers['retry-after']);

function githubSecondaryLimit(body){
  if(!body)return false;
  try {
    const {message}=JSON.parse(body.toString('utf8'));
    return typeof message==='string'&&/\bsecondary rate limits?\b/i.test(message);
  }catch{return false;}
}

export function checkStatus(status, headers={}, origin, body) {
  if (status >= 200 && status < 300) return;
  if (status === 404 || status === 410) throw new ReaderError('not_found','The source did not find this item.',status);
  const githubThrottle=status===403&&origin===githubApiOrigin&&
    (githubRateHeader(headers)||githubSecondaryLimit(body));
  if (status===429||githubThrottle) {
    const error=new ReaderError('rate_limited','The source rate limited this request.',status);
    const reset=origin===githubApiOrigin&&headers['x-ratelimit-remaining']==='0'?Number(headers['x-ratelimit-reset']):NaN;
    error.retryAfter=headers['retry-after']??(Number.isFinite(reset)&&reset>Date.now()/1000?String(Math.ceil(reset-Date.now()/1000)):undefined);
    throw error;
  }
  if (status === 401 || status === 403 || status === 451) throw new ReaderError('upstream_denied','The source denied access.',status);
  throw new ReaderError('upstream_error','The source returned an unsuccessful HTTP status.',status);
}

const MAX_BYTES = 1_048_576;
const v2exNodeTopicsPath=/^\/api\/v2\/nodes\/[A-Za-z0-9_-]{1,64}\/topics$/;

export function isAllowedV2exBearerTarget(url) {
  if(!(url instanceof URL)||url.protocol!=='https:'||url.hostname!=='www.v2ex.com'||url.port||
      url.username||url.password||url.hash||!v2exNodeTopicsPath.test(url.pathname))return false;
  const entries=[...url.searchParams.entries()];
  return entries.length===1&&entries[0][0]==='p'&&/^[1-9]\d{0,3}$/.test(entries[0][1])&&Number(entries[0][1])<=1000;
}

export const osvQueryUrl='https://api.osv.dev/v1/querybatch';
const osvEcosystems={npm:'npm',pypi:'PyPI','crates.io':'crates.io'};
const osvVersionPattern=/^[0-9][0-9a-z.!+_-]{0,127}$/i;
const osvPageTokenPattern=/^[A-Za-z0-9+/_=-]{1,4020}$/;
const osvQueryInputError=()=>new ReaderError('invalid_input','Supply one supported package version and a page token from the same OSV query.');

function buildOsvQueryBody(input={}) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw osvQueryInputError();
  const {ecosystem,name,version,page_token}=input;
  if(!Object.hasOwn(osvEcosystems,ecosystem)||typeof name!=='string'||!name.length||name.length>214||
    /[\u0000-\u001f\u007f]/.test(name)||typeof version!=='string'||!osvVersionPattern.test(version)||
    (page_token!==undefined&&(typeof page_token!=='string'||!osvPageTokenPattern.test(page_token))))throw osvQueryInputError();
  return {queries:[{package:{ecosystem:osvEcosystems[ecosystem],name},version,
    ...(page_token===undefined?{}:{page_token})}]};
}

export function decodeResponseBody(body,contentEncoding) {
  const encoding=String(contentEncoding??'').trim().toLowerCase();
  const gzipMagic=body[0]===0x1f&&body[1]===0x8b;
  let decode;
  if(encoding==='gzip'||((!encoding||encoding==='identity')&&gzipMagic))decode=gunzipSync;
  else if(encoding==='deflate')decode=inflateSync;
  else if(!encoding||encoding==='identity')return body;
  else throw new ReaderError('invalid_upstream_response','The source used an unsupported content encoding.');
  try{return decode(body,{maxOutputLength:MAX_BYTES});}
  catch(error){
    if(error?.code==='ERR_BUFFER_TOO_LARGE'){
      throw new ReaderError('response_too_large','The expanded response exceeded the response size limit.');
    }
    throw new ReaderError('invalid_upstream_response','The source returned invalid compressed data.');
  }
}


async function requestBytes(url,{signal,accept,readBadRequest=false,decompress=false,
  userAgent='ResearchHubMCP/0.1 (public content reader)',jsonBody,returnRedirects=true,youtubeSearchKey,bearerToken,zhihuRequestTimestamp,maxBytes=MAX_BYTES}={}) {
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES){
    throw new ReaderError('invalid_input','The response byte limit is invalid.');
  }
  // Arbitrary destinations have additional provider restrictions in publicUrl.
  url = checkedHttpsUrl(url, nonPublicHosts);
  signal ??= AbortSignal.timeout(15_000);
  try {
    const ip = await publicDns(url,signal);
    return await new Promise((resolve,reject)=>{
      const headers={Accept:accept ?? 'application/json','Accept-Encoding':decompress?'gzip, deflate':'identity',
        'User-Agent':userAgent,...(url.origin===githubApiOrigin?{'X-GitHub-Api-Version':'2026-03-10'}:{})};
      if(youtubeSearchKey!==undefined)headers['x-goog-api-key']=youtubeSearchKey;
      if(bearerToken!==undefined)headers.Authorization='Bearer '+bearerToken;
      if(zhihuRequestTimestamp!==undefined){
        headers['X-Request-Timestamp']=zhihuRequestTimestamp;
        headers['Content-Type']='application/json';
      }
      if(jsonBody!==undefined){
        headers['Content-Type']='application/json';
        headers['Content-Length']=Buffer.byteLength(jsonBody);
      }
      const req = request(url,{
        signal, agent:false, rejectUnauthorized:true, maxHeaderSize:16384,
        method:jsonBody===undefined?'GET':'POST', family:ip.family, autoSelectFamily:false,
        lookup:(_name, _options, callback)=>callback(null,ip.address,ip.family),
        headers,
      }, async res=>{
        try {
          const status = res.statusCode;
          if (returnRedirects&&[301,302,303,307,308].includes(status)) {
            res.destroy();
            return resolve({status,location:res.headers.location});
          }
          if(!returnRedirects&&status>=300&&status<400){
            throw new ReaderError('upstream_error','OSV returned an unsuccessful HTTP status.',status);
          }
          const githubDenial=status===403&&url.origin===githubApiOrigin&&!githubRateHeader(res.headers);
          const youtubeDenial=youtubeSearchKey!==undefined&&status===403;
          if(!(readBadRequest&&status===400)&&!githubDenial&&!youtubeDenial)checkStatus(status,res.headers,url.origin);
          if (Number(res.headers['content-length']) > maxBytes) throw new ReaderError('response_too_large','The source exceeded the response size limit.');
          const chunks = [];
          let length = 0;
          for await (const chunk of res) {
            length += chunk.length;
            if (length > maxBytes) throw new ReaderError('response_too_large','The source exceeded the response size limit.');
            chunks.push(chunk);
          }
          const body=Buffer.concat(chunks,length);
          const content=decompress?decodeResponseBody(body,res.headers['content-encoding']):body;
          if(githubDenial)checkStatus(status,res.headers,url.origin,content);
          resolve({status,body:content,type:res.headers['content-type'] ?? '',link:res.headers.link??null});
        } catch (e) {
          if (e instanceof ReaderError && e.kind === 'rate_limited') e.retryAfter ??= res.headers['retry-after'];
          res.destroy();
          reject(e);
        }
      });
      req.on('error',reject);
      if(jsonBody===undefined)req.end();
      else req.end(jsonBody);
    });
  } catch (e) {
    if (signal.aborted) throw timeoutError();
    if (e instanceof ReaderError) throw e;
    throw new ReaderError('network_error','The connection to the source failed.');
  }
}

export async function getBytes(url, {signal, accept, readBadRequest=false, decompress=false,maxBytes=MAX_BYTES,
  userAgent='ResearchHubMCP/0.1 (public content reader)',bearerToken} = {}) {
  if(bearerToken!==undefined){
    if(providerDebugLoggingEnabled()){
      throw new ReaderError('invalid_configuration','Authenticated requests are disabled while Node HTTP debug logging is enabled.');
    }
    if(!isAllowedV2exBearerTarget(url)){
      throw new ReaderError('unsafe_url','Authenticated requests are restricted to the documented V2EX node-topic page route.');
    }
    if(typeof bearerToken!=='string'||!/^[\x21-\x7e]{1,512}$/.test(bearerToken)){
      throw new ReaderError('invalid_configuration','The V2EX credential is not valid for an HTTP header.');
    }
  }
  return requestBytes(url,{signal,accept,readBadRequest,decompress,userAgent,bearerToken,maxBytes});
}

export async function getYouTubeSearchData({query,limit=5,order='relevance',page_token},apiKey,send=requestBytes) {
  assertYouTubeKeyTransportSafe();
  const params={part:'snippet',type:'video',maxResults:String(limit),order,q:query};
  if(page_token!==undefined)params.pageToken=page_token;
  const url = new URL('https://youtube.googleapis.com/youtube/v3/search');
  url.search = new URLSearchParams(params).toString();
  const response = await send(url,{
    signal:AbortSignal.timeout(15_000),accept:'application/json',readBadRequest:true,youtubeSearchKey:apiKey,
  });
  if (response.status===400 || response.status===403) {
    let data;
    try { data = decodeJsonResponse(response.body,response.type,'YouTube search'); }
    catch {}
    const errors = Array.isArray(data?.error?.errors) ? data.error.errors : [];
    if (response.status===400 && errors.some(error=>['keyExpired','keyInvalid'].includes(error?.reason))) {
      throw new ReaderError('upstream_denied','YouTube rejected the configured API key.',400);
    }
    if (response.status===403 && errors.some(error=>['quotaExceeded','rateLimitExceeded','dailyLimitExceeded','userRateLimitExceeded'].includes(error?.reason))) {
      throw new ReaderError('rate_limited','YouTube reported a quota or rate limit.',403);
    }
    checkStatus(response.status);
  }
  if (response.status!==200 || response.location) {
    throw new ReaderError('invalid_upstream_response','YouTube search returned an unusable response.');
  }
  return decodeJsonResponse(response.body,response.type,'YouTube search');
}

export async function getYouTubeCaptionBytes({videoId,trackId,signal},token=process.env.RESEARCH_HUB_YOUTUBE_CAPTIONS_ACCESS_TOKEN) {
  if (!token) throw new ReaderError('not_configured','An authorized YouTube captions OAuth access token is required.');
  if (!/^[A-Za-z0-9._~+/-]{1,2048}={0,2}$/.test(token) || providerDebugLoggingEnabled()) {
    throw new ReaderError('invalid_configuration','Configure a valid caption token and disable Node HTTP debug logging.');
  }
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || (trackId!==undefined && !/^[A-Za-z0-9_-]{1,160}$/.test(trackId))) {
    throw new ReaderError('invalid_input','Use an exact YouTube video and caption track ID.');
  }
  const url = new URL('https://youtube.googleapis.com/youtube/v3/captions');
  if (trackId===undefined) url.search = new URLSearchParams({part:'id,snippet',videoId});
  else {
    url.pathname += '/'+trackId;
    url.searchParams.set('tfmt','vtt');
  }
  const accept = trackId===undefined ? 'application/json' : 'text/vtt, application/octet-stream';
  const response = await requestBytes(url,{signal,accept,bearerToken:token});
  if (response.status!==200 || response.location || !response.body) {
    throw new ReaderError('invalid_upstream_response','YouTube did not return a usable authorized caption response.');
  }
  return {response,url};
}

export function decodeJsonResponse(body, contentType, source='The source') {
  const mediaType = typeof contentType==='string' ? contentType.split(';',1)[0].trim() : '';
  if (!body || !/^application\/(?:json|[\w.+-]+\+json)$/i.test(mediaType)) {
    throw new ReaderError('invalid_upstream_response',`${source} did not return JSON.`);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
  } catch {
    throw new ReaderError('invalid_upstream_response',`${source} returned malformed JSON.`);
  }
}

export async function getXRecentSearchPage(endpoint,token) {
  if(endpoint.origin!=='https://api.x.com'||endpoint.pathname!=='/2/tweets/search/recent')throw unsafe();
  if(providerDebugLoggingEnabled()){
    throw new ReaderError('unsafe_configuration','Disable Node HTTP, HTTPS, fetch and Undici debug logging before using X credentials.');
  }
  const response=await requestBytes(endpoint,{bearerToken:token,decompress:true});
  if(response.location)throw new ReaderError('invalid_upstream_response','X redirected the recent-search request.');
  return decodeJsonResponse(response.body,response.type,'X');
}

export async function getZhihuQuestionPage(url,accessSecret) {
  if(url.origin!=='https://developer.zhihu.com'||url.username||url.password||
     url.pathname!=='/api/v1/content/question_answers')throw unsafe();
  if(providerDebugLoggingEnabled()||typeof accessSecret!=='string'||!/^[\x21-\x7e]{1,512}$/.test(accessSecret)){
    throw new ReaderError('unsafe_configuration','Use a valid Zhihu access secret with Node HTTP debug logging disabled.');
  }
  const response=await requestBytes(url,{
    signal:AbortSignal.timeout(12_000),accept:'application/json',bearerToken:accessSecret,
    zhihuRequestTimestamp:String(Math.floor(Date.now()/1000)),decompress:true,
  });
  if(response.status!==200||response.location){
    throw new ReaderError('invalid_upstream_response','Zhihu did not return a usable answer page.');
  }
  return decodeJsonResponse(response.body,response.type,'Zhihu');
}

export async function queryOsvVersion(input={}, {signal}={}) {
  const body=buildOsvQueryBody(input);
  signal??=AbortSignal.timeout(25_000);
  const response=await requestBytes(new URL(osvQueryUrl),{signal,returnRedirects:false,
    jsonBody:JSON.stringify(body),userAgent:'ResearchHubMCP/0.1 (public content reader)'});
  return decodeJsonResponse(response.body,response.type,'OSV');
}

export async function getJson(url, {mapBadRequest,mapRedirect,withLink=false,...options} = {}) {
  const response = await getBytes(url,{...options,readBadRequest:Boolean(mapBadRequest)});
  if(response.location&&mapRedirect)throw mapRedirect(response.status,response.location);
  if (response.location) throw new ReaderError('invalid_upstream_response','The source did not return JSON.');
  let data;
  try { data=decodeJsonResponse(response.body,response.type); }
  catch(error) {
    if(response.status===400)checkStatus(response.status);
    throw error;
  }
  if(response.status===400){
    const error=mapBadRequest(data);
    if(error)throw error;
    checkStatus(response.status);
  }
  return withLink?{data,link:response.link}:data;
}

export async function fetchFeed(value, signal = AbortSignal.timeout(15_000)) {
  let url = publicUrl(value);
  for (let i = 0; i <= 3; i++) {
    const response = await getBytes(url,{signal,accept:'application/rss+xml, application/atom+xml, application/xml, text/xml'});
    if (response.body) {
      let text;
      try { text = new TextDecoder('utf-8',{fatal:true}).decode(response.body); }
      catch { throw new ReaderError('invalid_upstream_response','Feed must be UTF-8 XML.'); }
      return {text,url};
    }
    try { url = publicUrl(new URL(response.location ?? '',url).href); }
    catch { throw unsafe(); }
  }
  throw new ReaderError('redirect_limit','The feed exceeded the redirect limit.');
}
