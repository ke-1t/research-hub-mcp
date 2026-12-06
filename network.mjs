import { setTimeout as delay } from 'node:timers/promises';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { debuglog } from 'node:util';
import ipaddr from 'ipaddr.js';

export class ReaderError extends Error {
  constructor(kind, message, upstreamStatus) {
    super(message);
    this.kind = kind;
    if (upstreamStatus) this.upstreamStatus = upstreamStatus;
  }
}

const httpDebug=debuglog('http');
const httpsDebug=debuglog('https');
export function assertYouTubeKeyTransportSafe() {
  if(httpDebug.enabled||httpsDebug.enabled){
    throw new ReaderError('invalid_configuration','YouTube search is disabled while HTTP debug logging is enabled.');
  }
}

export function pace(interval, {waitAfterRequest=false}={}) {
  let tail=Promise.resolve(),nextAt=0,blockedUntil=0,pending=0;
  return async (signal,request)=>{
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
      if(Date.now()<blockedUntil)throw new ReaderError('rate_limited','The provider is in a cooldown after an earlier rate limit.',429);
      while(nextAt>performance.now())await delay(Math.ceil(nextAt-performance.now()),undefined,{signal});
      if(!waitAfterRequest)nextAt=performance.now()+interval;
      try{return await request();}
      catch(error){
        if(error instanceof ReaderError&&error.kind==='rate_limited'){
          const header=String(error.retryAfter??'');
          const remaining=/^\d+$/.test(header)?Number(header)*1000:Date.parse(header)-Date.now();
          blockedUntil=Date.now()+Math.max(1000,Number.isFinite(remaining)?remaining:60_000);
        }
        throw error;
      }finally{
        if(waitAfterRequest)nextAt=performance.now()+interval;
      }
    });
    // A canceled caller returns immediately, but its slot remains bounded until the queue reaches it.
    tail=task.catch(()=>{}).finally(()=>{pending--;});
    return Promise.race([task,canceled]);
  };
}

const restricted = ['localhost','local','internal','lan','home','test','invalid','onion',
  'reddit.com','redd.it','redditmedia.com','redditstatic.com','redditinc.com',
  'youtube.com','youtu.be','youtube-nocookie.com','googlevideo.com','ytimg.com',
  'x.com','twitter.com','t.co','fixupx.com','fxtwitter.com','vxtwitter.com',
  'r.jina.ai','s.jina.ai'];
const secretKey = /^(?:access[-_]?token|api[-_]?key|auth(?:orization)?|bearer|cookie|jwt|password|session(?:id)?|sig(?:nature)?|token|x-amz-.+)$/i;
const hostnameRe = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const unsafe = () => new ReaderError('unsafe_url','Use a public HTTPS URL without credentials or a custom port.');

export function publicUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/.test(value) || !/^https:\/\//i.test(value)) throw unsafe();
  let url;
  try { url = new URL(value); } catch { throw unsafe(); }
  const hostname = url.hostname.replace(/\.$/,'');
  if (url.username || url.password || url.port || hostname !== url.hostname ||
      !hostnameRe.test(hostname) || restricted.some(h => hostname === h || hostname.endsWith('.'+h)) ||
      [...url.searchParams.keys()].some(k => secretKey.test(k))) throw unsafe();
  url.hash = '';
  return url;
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

export function checkStatus(status) {
  if (status >= 200 && status < 300) return;
  if (status === 404 || status === 410) throw new ReaderError('not_found','The source did not find this item.',status);
  if (status === 401 || status === 403 || status === 451) throw new ReaderError('upstream_denied','The source denied access.',status);
  if (status === 429) throw new ReaderError('rate_limited','The source rate limited this request.',status);
  throw new ReaderError('upstream_error','The source returned an unsuccessful HTTP status.',status);
}

const MAX_BYTES = 1_048_576;
async function requestBytes(url, {signal, accept, readBadRequest=false, readForbidden=false, requestHeaders={}} = {}) {
  signal ??= AbortSignal.timeout(15_000);
  try {
    const ip = await publicDns(url,signal);
    return await new Promise((resolve,reject)=>{
      const req = request(url,{
        signal, agent:false, rejectUnauthorized:true, maxHeaderSize:16384,
        method:'GET', family:ip.family, autoSelectFamily:false,
        lookup:(_name, _options, callback)=>callback(null,ip.address,ip.family),
        headers:{Accept:accept ?? 'application/json','Accept-Encoding':'identity',
          'User-Agent':'ResearchHubMCP/0.1 (public content reader)',...requestHeaders},
      }, async res=>{
        try {
          const status = res.statusCode;
          if ([301,302,303,307,308].includes(status)) {
            res.destroy();
            return resolve({status,location:res.headers.location});
          }
          if(!(readBadRequest&&status===400)&&!(readForbidden&&status===403))checkStatus(status);
          if (Number(res.headers['content-length']) > MAX_BYTES) throw new ReaderError('response_too_large','The source exceeded the response size limit.');
          const chunks = [];
          let length = 0;
          for await (const chunk of res) {
            length += chunk.length;
            if (length > MAX_BYTES) throw new ReaderError('response_too_large','The source exceeded the response size limit.');
            chunks.push(chunk);
          }
          resolve({status,body:Buffer.concat(chunks,length),type:res.headers['content-type'] ?? ''});
        } catch (e) {
          if (e instanceof ReaderError && e.kind === 'rate_limited') e.retryAfter = res.headers['retry-after'];
          res.destroy();
          reject(e);
        }
      });
      req.on('error',reject);
      req.end();
    });
  } catch (e) {
    if (signal.aborted) throw timeoutError();
    if (e instanceof ReaderError) throw e;
    throw new ReaderError('network_error','The connection to the source failed.');
  }
}

export async function getBytes(url, options = {}) {
  const {signal,accept,readBadRequest=false}=options;
  return requestBytes(url,{signal,accept,readBadRequest});
}

const youtubeSearchUrl = query => {
  const url=new URL('https://www.googleapis.com/youtube/v3/search');
  url.search=new URLSearchParams({part:'snippet',type:'video',maxResults:'10',q:query}).toString();
  return url;
};

export async function getYouTubeSearchData(query,apiKey,send=requestBytes) {
  assertYouTubeKeyTransportSafe();
  const response=await send(youtubeSearchUrl(query),{
    signal:AbortSignal.timeout(15_000),accept:'application/json',readBadRequest:true,readForbidden:true,
    requestHeaders:{'x-goog-api-key':apiKey},
  });
  if(response.status===400||response.status===403){
    let data;
    if(Buffer.isBuffer(response.body)&&/^application\/(?:json|[\w.+-]+\+json)\b/i.test(response.type??'')){
      try{data=JSON.parse(response.body.toString('utf8'));}catch{}
    }
    const errors=Array.isArray(data?.error?.errors)?data.error.errors:[];
    if(response.status===400&&errors.some(error=>['keyExpired','keyInvalid'].includes(error?.reason))){
      throw new ReaderError('upstream_denied','YouTube rejected the API key. Replace or reconfigure it.',400);
    }
    if(response.status===403&&errors.some(error=>['quotaExceeded','rateLimitExceeded','dailyLimitExceeded','userRateLimitExceeded'].includes(error?.reason))){
      throw new ReaderError('rate_limited','YouTube reported a quota or rate limit.',403);
    }
    checkStatus(response.status);
  }
  if(response.location||!Buffer.isBuffer(response.body)||!response.body.length||
      !/^application\/(?:json|[\w.+-]+\+json)\b/i.test(response.type??'')) {
    throw new ReaderError('invalid_upstream_response','YouTube search returned an unusable response.');
  }
  try{return JSON.parse(response.body.toString('utf8'));}
  catch{throw new ReaderError('invalid_upstream_response','YouTube search returned malformed JSON.');}
}

export async function getJson(url, {mapBadRequest,...options} = {}) {
  const response = await getBytes(url,{...options,readBadRequest:Boolean(mapBadRequest)});
  if (response.location || !response.body || !/^application\/(?:json|[\w.+-]+\+json)\b/i.test(response.type)) {
    if(response.status===400)checkStatus(response.status);
    throw new ReaderError('invalid_upstream_response','The source did not return JSON.');
  }
  let data;
  try { data=JSON.parse(response.body.toString('utf8')); }
  catch {
    if(response.status===400)checkStatus(response.status);
    throw new ReaderError('invalid_upstream_response','The source returned malformed JSON.');
  }
  if(response.status===400){
    const error=mapBadRequest(data);
    if(error)throw error;
    checkStatus(response.status);
  }
  return data;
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
