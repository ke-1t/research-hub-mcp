import { createHash, createHmac, randomUUID } from 'node:crypto';
import { checkStatus, decodeJsonResponse, ReaderError } from './network.mjs';

const archiveEndpoint = 'https://member.bilibili.com/arcopen/fn/archive/view';
const maxResponseBytes = 262_144;
const resourceIdPattern = /^BV[A-Za-z0-9]{10}$/;
const credentialLoggingNamespaces = new Set(['http','https','undici','fetch']);
const invalidInput = () => new ReaderError('invalid_input','Supply one Bilibili BV resource ID.');
const invalidResponse = () => new ReaderError('invalid_upstream_response','Bilibili returned an unexpected archive response.');

function readCredentials(env) {
  const credentials = {
    clientId: env.BILIBILI_OPEN_PLATFORM_CLIENT_ID,
    appSecret: env.BILIBILI_OPEN_PLATFORM_APP_SECRET,
    accessToken: env.BILIBILI_OPEN_PLATFORM_ACCESS_TOKEN,
  };
  if (Object.values(credentials).some(value=>typeof value!=='string' || !/^[\x21-\x7e]{1,4096}$/.test(value))) {
    throw new ReaderError('not_configured','Configure a dedicated Bilibili Open Platform app and creator-authorized access token.');
  }
  return credentials;
}

function hasCredentialLogging(env) {
  return ['NODE_DEBUG','NODE_DEBUG_NATIVE'].some(name=>{
    const value = env[name];
    if (typeof value!=='string') return false;
    return value.split(/[\s,]+/).filter(Boolean).some(namespace=>
      namespace==='*' || namespace.toLowerCase()==='all' || credentialLoggingNamespaces.has(namespace.toLowerCase()));
  });
}

function signedHeaders(credentials, timestamp, nonce) {
  const signed = {
    'x-bili-accesskeyid':credentials.clientId,
    'x-bili-content-md5':createHash('md5').update('').digest('hex'),
    'x-bili-signature-method':'HMAC-SHA256',
    'x-bili-signature-nonce':nonce,
    'x-bili-signature-version':'2.0',
    'x-bili-timestamp':String(timestamp),
  };
  const canonical = Object.keys(signed).sort().map(name=>`${name}:${signed[name]}`).join('\n');
  const authorization = createHmac('sha256',credentials.appSecret).update(canonical,'utf8').digest('hex');
  return {
    Accept:'application/json',
    'Content-Type':'application/json',
    'Access-Token':credentials.accessToken,
    Authorization:authorization,
    'X-Bili-Accesskeyid':signed['x-bili-accesskeyid'],
    'X-Bili-Content-Md5':signed['x-bili-content-md5'],
    'X-Bili-Signature-Method':signed['x-bili-signature-method'],
    'X-Bili-Signature-Nonce':signed['x-bili-signature-nonce'],
    'X-Bili-Signature-Version':signed['x-bili-signature-version'],
    'X-Bili-Timestamp':signed['x-bili-timestamp'],
  };
}

async function responseBytes(response) {
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength>maxResponseBytes) {
    throw new ReaderError('response_too_large','Bilibili returned an oversized archive response.');
  }
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length>maxResponseBytes) throw new ReaderError('response_too_large','Bilibili returned an oversized archive response.');
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length>maxResponseBytes) {
        try { await reader.cancel(); } catch {}
        throw new ReaderError('response_too_large','Bilibili returned an oversized archive response.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk,offset);
    offset += chunk.length;
  }
  return bytes;
}

function text(value,limit) {
  if (typeof value!=='string') return null;
  const clean = value.toWellFormed().trim();
  return clean ? clean.slice(0,limit).toWellFormed() : null;
}

function coverUrl(value) {
  if (typeof value!=='string' || value.length>2048) return null;
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol!=='https:' || url.username || url.password || url.port ||
        !(host.endsWith('.hdslb.com') || host==='archive.biliimg.com')) return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

function observedTime(value) {
  if (!Number.isSafeInteger(value) || value<0) return null;
  const date = new Date(value*1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function apiFailure(code) {
  if (code===123004 || code===123005) throw new ReaderError('not_found','Bilibili did not find an available archive.');
  if ([123001,127001,127002,127003,127004,127005,127006,127007,127008,127010,127011,127304,127305].includes(code)) {
    throw new ReaderError('upstream_denied','Bilibili rejected the authorized archive request.');
  }
  if (code===127009 || code===127306) throw new ReaderError('rate_limited','Bilibili limited this archive request.');
  throw new ReaderError('upstream_error','Bilibili reported an unsuccessful archive request.');
}

export async function readBilibiliAuthorizedArchive({resource_id}, {
  env=process.env,
  fetchImpl=fetch,
  now=Date.now,
  nonce=randomUUID,
  signal=AbortSignal.timeout(15_000),
}={}) {
  if (typeof resource_id!=='string' || !resourceIdPattern.test(resource_id)) throw invalidInput();
  const credentials = readCredentials(env);
  if (hasCredentialLogging(env)) {
    throw new ReaderError('unsafe_configuration','Disable Node HTTP, HTTPS, fetch and Undici debug logging before using Bilibili credentials.');
  }

  const url = new URL(archiveEndpoint);
  url.searchParams.set('resource_id',resource_id);
  const headers = signedHeaders(credentials,Math.floor(now()/1000),nonce());
  let response;
  try {
    response = await fetchImpl(url,{method:'GET',headers,signal,redirect:'error'});
  } catch {
    if (signal.aborted) throw new ReaderError('timeout','The Bilibili archive request exceeded its deadline.');
    throw new ReaderError('network_error','The connection to Bilibili Open Platform failed.');
  }
  if (!response || !Number.isInteger(response.status)) throw invalidResponse();
  const retryAfter = response.headers?.get?.('retry-after');
  checkStatus(response.status,retryAfter?{'retry-after':retryAfter}:{},new URL(archiveEndpoint).origin);
  let body;
  try { body = await responseBytes(response); }
  catch (error) {
    if (signal.aborted) throw new ReaderError('timeout','The Bilibili archive request exceeded its deadline.');
    if (error instanceof ReaderError) throw error;
    throw new ReaderError('network_error','The Bilibili archive response could not be read.');
  }
  const payload = decodeJsonResponse(body,response.headers?.get?.('content-type'),'Bilibili Open Platform');
  if (!Number.isInteger(payload?.code)) throw invalidResponse();
  if (payload.code!==0) apiFailure(payload.code);
  const data = payload.data;
  if (!data || typeof data!=='object' || Array.isArray(data)) throw invalidResponse();
  if (data.resource_id!==resource_id) throw new ReaderError('identity_mismatch','Bilibili returned a different archive.');

  const rawTags = typeof data.tag==='string' ? data.tag.split(',').map(value=>value.trim()).filter(Boolean) : [];
  const tags = rawTags.slice(0,20).map(value=>value.toWellFormed().slice(0,100).toWellFormed());
  const description = text(data.desc,2000);
  const title = text(data.title,300);
  return {
    provider:'bilibili_open_platform',
    status:'ok',
    coverage:'one_creator_authorized_archive_metadata_record',
    resource_id,
    source_url:`https://www.bilibili.com/video/${resource_id}`,
    title,
    title_truncated:typeof data.title==='string' && data.title.length>300,
    description,
    description_truncated:typeof data.desc==='string' && data.desc.toWellFormed().trim().length>2000,
    tags,
    tags_truncated:rawTags.length>tags.length || rawTags.some(value=>value.length>100),
    cover_url:coverUrl(data.cover),
    category_id:Number.isSafeInteger(data.tid) ? data.tid : null,
    copyright_code:[1,2].includes(data.copyright) ? data.copyright : null,
    review_state:Number.isSafeInteger(data.addit_info?.state) ? data.addit_info.state : null,
    review_state_description:text(data.addit_info?.state_desc,200),
    created_at:observedTime(data.ctime),
    published_at:observedTime(data.ptime),
    duration_seconds:Number.isSafeInteger(data.video_info?.duration) && data.video_info.duration>=0
      ? data.video_info.duration : null,
    retrieved_at:new Date(now()).toISOString(),
  };
}
