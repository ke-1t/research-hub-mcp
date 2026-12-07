import {DomUtils, parseDocument} from 'htmlparser2';
import {getJson, pace, ReaderError, safeUrl} from './network.mjs';

const endpoint='https://commons.wikimedia.org/w/api.php';
const userAgent='ResearchHubMCP-Commons/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const timeoutMs=15_000;
const maxTextChars=1000;
const metadataKeys=['Artist','Credit','Attribution','LicenseShortName','LicenseUrl',
  'UsageTerms','AttributionRequired','Copyrighted','Restrictions'];
const schedule=pace(1100);
const secretLike=/(?:\b(?:api[_ -]?key|access[_ -]?token|authorization|auth|bearer|cookie|password|passwd|secret|session(?:[_ -]?id)?|token)\b\s*[:=]\s*\S+)/i;

const errorMessages=Object.freeze({
  invalid_input:'Supply one exact Wikimedia Commons File title.',
  busy:'Too many Wikimedia Commons requests are waiting.',
  timeout:'The Wikimedia Commons request exceeded its time limit.',
  not_found:'Wikimedia Commons did not find this file.',
  identity_mismatch:'Wikimedia Commons returned a different file.',
  upstream_denied:'Wikimedia Commons denied this request.',
  rate_limited:'Wikimedia Commons rate limited this request.',
  upstream_error:'Wikimedia Commons returned an unsuccessful response.',
  invalid_upstream_response:'Wikimedia Commons returned an unexpected response.',
  response_too_large:'The Wikimedia Commons response exceeded the size limit.',
  dns_failed:'The Wikimedia Commons hostname could not be resolved.',
  network_error:'The connection to Wikimedia Commons failed.',
  unsafe_url:'The Wikimedia Commons request was rejected as unsafe.',
});

const invalidInput=()=>new ReaderError('invalid_input',errorMessages.invalid_input);
const malformed=()=>new ReaderError('invalid_upstream_response',errorMessages.invalid_upstream_response);
const plainObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

function normalizedFileTitle(value){
  if(typeof value!=='string'||value.length>255||/[\u0000-\u001f\u007f#|<>{}\[\]]/.test(value)||
      value!==value.trim()||!/^File:/i.test(value)||secretLike.test(value))return null;
  let name=value.slice(5).replaceAll('_',' ');
  if(!name||name!==name.trim()||!/\p{L}|\p{N}/u.test(name))return null;
  const first=[...name][0];
  const upper=[...first.toUpperCase()];
  if(upper.length===1)name=upper[0]+name.slice(first.length);
  return `File:${name}`;
}

function validTimestamp(value){
  const match=typeof value==='string'&&
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match)return false;
  const [,yearText,monthText,dayText,hourText,minuteText,secondText]=match;
  const year=Number(yearText),month=Number(monthText),day=Number(dayText);
  const hour=Number(hourText),minute=Number(minuteText),second=Number(secondText);
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  return month>=1&&month<=12&&day>=1&&day<=days[month-1]&&
    hour<=23&&minute<=59&&second<=59&&Number.isFinite(Date.parse(value));
}

function fieldText(extmetadata,key,maxChars=maxTextChars){
  const field=extmetadata[key];
  if(field===undefined)return {text:null,truncated:false};
  if(!plainObject(field)||typeof field.value!=='string')throw malformed();
  const document=parseDocument(field.value);
  for(const node of DomUtils.findAll(item=>['script','style','iframe','object'].includes(item.name),document.children)){
    DomUtils.removeElement(node);
  }
  const text=DomUtils.textContent(document).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/gu,' ').trim();
  if(!text||secretLike.test(text))return {text:null,truncated:false};
  return {text:text.slice(0,maxChars).toWellFormed(),truncated:text.length>maxChars};
}

function fieldBoolean(extmetadata,key){
  const field=fieldText(extmetadata,key,16);
  if(field.text===null)return null;
  if(field.text.toLowerCase()==='true')return true;
  if(field.text.toLowerCase()==='false')return false;
  return null;
}

function fieldRestrictions(extmetadata){
  const field=extmetadata.Restrictions;
  if(field===undefined)return {values:null,truncated:false};
  if(!plainObject(field))throw malformed();
  const entries=typeof field.value==='string'?field.value.split('|'):field.value;
  if(!Array.isArray(entries))throw malformed();
  const truncated=entries.length>10;
  const values=entries.slice(0,10).map(value=>{
    if(typeof value!=='string'||/[\u0000-\u001f\u007f]/.test(value))throw malformed();
    const text=value.replace(/\s+/gu,' ').trim();
    if(!text||secretLike.test(text))return null;
    return text.slice(0,100).toWellFormed();
  }).filter(Boolean);
  return {values:values.length||Array.isArray(field.value)?values:null,
    truncated:truncated||entries.some(value=>typeof value==='string'&&value.length>100)};
}

function licenseLink(value,base){
  const legacy=/^http:\/\/creativecommons\.org\/(?:licenses|publicdomain)\/[a-z-]+\/\d\.\d(?:\/[a-zA-Z0-9-]+)*\/?$/i;
  const candidate=legacy.test(value)?'https://'+value.slice(7):value;
  return safeUrl(candidate,base);
}

function fieldUrl(extmetadata,key){
  const field=extmetadata[key];
  if(field===undefined)return null;
  if(!plainObject(field)||typeof field.value!=='string')throw malformed();
  const candidates=[];
  const direct=licenseLink(field.value);
  if(direct)candidates.push(direct);
  const document=parseDocument(field.value);
  for(const anchor of DomUtils.findAll(item=>item.name==='a',document.children)){
    const href=anchor.attribs?.href;
    const url=typeof href==='string'?licenseLink(href,endpoint):null;
    if(url)candidates.push(url);
  }
  const unique=[...new Set(candidates)];
  return unique.length===1?unique[0]:null;
}

function apiFailure(data){
  if(data?.errors===undefined)return null;
  if(!Array.isArray(data.errors)||!data.errors.length)return malformed();
  const code=data.errors[0]?.code;
  if(typeof code!=='string')return malformed();
  if(['readapidenied','permissiondenied','badaccess-groups','blocked'].includes(code))
    return new ReaderError('upstream_denied',errorMessages.upstream_denied);
  if(['ratelimited','maxlag'].includes(code))
    return new ReaderError('rate_limited',errorMessages.rate_limited);
  if(['missingtitle','noimage'].includes(code))
    return new ReaderError('not_found',errorMessages.not_found);
  return new ReaderError('upstream_error',errorMessages.upstream_error);
}

function failure(error){
  let kind=error instanceof ReaderError&&Object.hasOwn(errorMessages,error.kind)?error.kind:'network_error';
  if(error?.name==='AbortError'||error?.name==='TimeoutError')kind='timeout';
  const upstreamStatus=error instanceof ReaderError&&Number.isInteger(error.upstreamStatus)&&
    error.upstreamStatus>=100&&error.upstreamStatus<=599?error.upstreamStatus:null;
  return {kind,message:errorMessages[kind],...(upstreamStatus?{upstream_status:upstreamStatus}:{})};
}

function errorResult(error){
  return {provider:'wikimedia_commons',status:'error',retrieved_at:new Date().toISOString(),error:failure(error)};
}

function requestUrl(title){
  const url=new URL(endpoint);
  url.search=new URLSearchParams({action:'query',titles:title,prop:'imageinfo|revisions',
    rvprop:'ids|timestamp',rvlimit:'1',iiprop:'timestamp|mime|size|extmetadata',iilimit:'1',
    iiextmetadatafilter:metadataKeys.join('|'),iiextmetadatalanguage:'en',
    format:'json',formatversion:'2',errorformat:'raw'});
  return url;
}

function pageUrl(title){
  return `https://commons.wikimedia.org/wiki/${encodeURIComponent(title.replaceAll(' ','_'))}`;
}

function revisionUrl(id){
  const url=new URL('/w/index.php','https://commons.wikimedia.org');
  url.searchParams.set('oldid',String(id));
  return url.href;
}

function exactPage(data,title){
  const apiError=apiFailure(data);
  if(apiError)throw apiError;
  const pages=data?.query?.pages;
  if(!Array.isArray(pages)||pages.length!==1||!plainObject(pages[0]))throw malformed();
  const page=pages[0];
  if(Object.hasOwn(page,'missing'))throw new ReaderError('not_found',errorMessages.not_found);
  if(page.ns!==6||typeof page.title!=='string'||
      page.title.replaceAll('_',' ').normalize('NFC')!==title.replaceAll('_',' ').normalize('NFC')){
    throw new ReaderError('identity_mismatch',errorMessages.identity_mismatch);
  }
  if(!Number.isSafeInteger(page.pageid)||page.pageid<1||!Array.isArray(page.revisions)||
      page.revisions.length!==1||!plainObject(page.revisions[0])||
      !Number.isSafeInteger(page.revisions[0].revid)||page.revisions[0].revid<1||
      !validTimestamp(page.revisions[0].timestamp)||!Array.isArray(page.imageinfo)||
      page.imageinfo.length!==1||!plainObject(page.imageinfo[0]))throw malformed();
  return {page,revision:page.revisions[0],image:page.imageinfo[0]};
}

function projectFile(data,title){
  const {page,revision,image}=exactPage(data,title);
  const extmetadata=image.extmetadata===undefined?{}:image.extmetadata;
  if(!plainObject(extmetadata))throw malformed();
  const artist=fieldText(extmetadata,'Artist');
  const credit=fieldText(extmetadata,'Credit');
  const customAttribution=fieldText(extmetadata,'Attribution');
  const licenseShortName=fieldText(extmetadata,'LicenseShortName',200);
  const usageTerms=fieldText(extmetadata,'UsageTerms',500);
  const licenseUrl=fieldUrl(extmetadata,'LicenseUrl');
  const attributionRequired=fieldBoolean(extmetadata,'AttributionRequired');
  const copyrighted=fieldBoolean(extmetadata,'Copyrighted');
  const restrictions=fieldRestrictions(extmetadata);
  const uploadedAt=validTimestamp(image.timestamp)?image.timestamp:null;
  const mimeType=typeof image.mime==='string'&&image.mime.length<=100&&
    /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(image.mime)?image.mime:null;
  const sizeBytes=Number.isSafeInteger(image.size)&&image.size>=0?image.size:null;
  const attributionMethod=customAttribution.text?'custom':artist.text||credit.text?'artist_credit':'unavailable';
  const missing=Object.entries({
    file_version_uploaded_at:!uploadedAt,
    'media.mime_type':!mimeType,
    'media.size_bytes':sizeBytes===null,
    'license.short_name':!licenseShortName.text,
    'license.url':!licenseUrl,
    'attribution.required':attributionRequired===null,
    attribution:attributionRequired===true&&attributionMethod==='unavailable',
  }).filter(([,value])=>value).map(([field])=>field);
  const truncated=Object.entries({
    'attribution.custom_text':customAttribution.truncated,
    'attribution.artist':!customAttribution.text&&artist.truncated,
    'attribution.credit':!customAttribution.text&&credit.truncated,
    'license.short_name':licenseShortName.truncated,
    'license.usage_terms':usageTerms.truncated,
    restrictions:restrictions.truncated,
  }).filter(([,value])=>value).map(([field])=>field);
  const partial=Boolean(missing.length||truncated.length);
  return {provider:'wikimedia_commons',status:partial?'partial':'ok',coverage:'one_exact_file',
    retrieved_at:new Date().toISOString(),file:{title:page.title,page_id:page.pageid,source_url:pageUrl(page.title)},
    page_revision:{id:revision.revid,timestamp:revision.timestamp,source_url:revisionUrl(revision.revid)},
    file_version_uploaded_at:uploadedAt,media:{mime_type:mimeType,size_bytes:sizeBytes},
    license:{source:'commons_extmetadata',assessment:'observed_only',short_name:licenseShortName.text,
      usage_terms:usageTerms.text,url:licenseUrl,copyrighted},
    attribution:{required:attributionRequired,method:attributionMethod,
      custom_text:customAttribution.text,artist:customAttribution.text?null:artist.text,
      credit:customAttribution.text?null:credit.text},
    restrictions:restrictions.values,
    ...(partial?{missing_fields:missing,truncated_fields:truncated}:{})};
}

export async function readWikimediaCommonsFile(input={},json=getJson){
  try{
    const title=normalizedFileTitle(input?.title);
    if(!title||typeof json!=='function')throw invalidInput();
    const signal=AbortSignal.timeout(timeoutMs);
    const url=requestUrl(title);
    const request=()=>json(url,{signal,userAgent});
    const data=await (json===getJson?schedule(signal,request):request());
    return projectFile(data,title);
  }catch(error){
    return errorResult(error);
  }
}
