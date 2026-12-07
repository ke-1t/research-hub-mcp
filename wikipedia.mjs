import {parseDocument, DomUtils} from 'htmlparser2';
import {getJson, pace, ReaderError, safeUrl} from './network.mjs';

const hosts=Object.freeze({en:'en.wikipedia.org',ja:'ja.wikipedia.org'});
const apiPath='/w/rest.php/v1';
const actionApiPath='/w/api.php';
const userAgent='ResearchHubMCP-Wikipedia/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const wikidataUserAgent='ResearchHubMCP-Wikidata/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const wikidataApi='https://www.wikidata.org/w/api.php';
const timeoutMs=15_000;
const maxLimit=10;
const maxExcerptChars=1000;
const excerptLicense=/^https:\/\/creativecommons\.org\/licenses\/by-sa\/(?:3\.0|4\.0)\/(?:deed(?:\.[a-z-]+)?)?$/i;
const schedule=pace(1100);
const secretLike=/(?:\b(?:api[_ -]?key|access[_ -]?token|authorization|auth|bearer|cookie|password|passwd|secret|session(?:[_ -]?id)?|token)\b\s*[:=]\s*\S+)/i;

const errorMessages=Object.freeze({
  invalid_input:'Supply a Wikipedia search phrase or page title, a supported language, and a limit from 1 to 10.',
  busy:'Too many Wikipedia requests are queued.',
  timeout:'The Wikipedia request exceeded its time limit.',
  not_found:'Wikipedia did not find this page.',
  identity_mismatch:'Wikipedia returned a different page than the requested title.',
  upstream_denied:'Wikipedia denied this request.',
  rate_limited:'Wikipedia rate limited this request.',
  upstream_error:'Wikipedia returned an unsuccessful response.',
  invalid_upstream_response:'Wikipedia returned an unexpected response.',
  response_too_large:'The Wikipedia response exceeded the size limit.',
  dns_failed:'The Wikipedia hostname could not be resolved.',
  network_error:'The connection to Wikipedia failed.',
  unsafe_url:'The Wikipedia request was rejected as unsafe.',
});

const invalidInput=()=>new ReaderError('invalid_input',errorMessages.invalid_input);
const malformed=()=>new ReaderError('invalid_upstream_response',errorMessages.invalid_upstream_response);
const now=()=>new Date().toISOString();

function safeText(value,maxLength) {
  if(typeof value!=='string'||/[\u0000-\u001f\u007f]/.test(value))return null;
  const result=value.replace(/\s+/gu,' ').trim();
  return result&&result.length<=maxLength?result:null;
}

function languageHost(language) {
  return typeof language==='string'&&Object.hasOwn(hosts,language)?hosts[language]:null;
}

function cleanSearchInput(value,maxLength) {
  const result=safeText(value,maxLength);
  if(!result||!/[\p{L}\p{N}]/u.test(result)||secretLike.test(result))return null;
  return result;
}

function pageUrl(host,key) {
  return `https://${host}/wiki/${encodeURIComponent(key.replace(/\s+/gu,'_'))}`;
}

function canonicalPageKey(value) {
  const text=safeText(value,500);
  if(!text)return null;
  const key=text.replace(/[\s_]+/gu,'_').replace(/^_+|_+$/g,'');
  if(!key)return null;
  // MediaWiki title casing is not the same as JavaScript's Unicode casing.
  return key.replace(/^[a-z]/,character=>character.toUpperCase());
}

function validTimestamp(value) {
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

function resultPage(item,host) {
  const id=item?.id;
  const key=safeText(item?.key,500);
  const title=safeText(item?.title,300);
  if(!Number.isSafeInteger(id)||id<1||!key||!title||key.includes('#')||
      secretLike.test(key)||secretLike.test(title)||typeof item?.excerpt!=='string'||
      !(typeof item?.description==='string'||item?.description===null))return null;
  const rawDescription=safeText(item.description,240);
  const description=rawDescription&&!secretLike.test(rawDescription)?
    {text:rawDescription,source:'wikipedia_search_api',license:null}:null;
  return {page_id:id,title,source_url:pageUrl(host,key),description};
}

function pageMetadata(data,host) {
  const id=data?.id;
  const key=safeText(data?.key,500);
  const title=safeText(data?.title,300);
  const revisionId=data?.latest?.id;
  const timestamp=data?.latest?.timestamp;
  const model=safeText(data?.content_model,80);
  const licenseTitle=safeText(data?.license?.title,200);
  const licenseUrl=typeof data?.license?.url==='string'&&data.license.url.length<=2048
    ?safeUrl(data.license.url,`https://${host}/`):null;
  if(!Number.isSafeInteger(id)||id<1||!key||!title||key.includes('#')||
      secretLike.test(key)||secretLike.test(title)||!Number.isSafeInteger(revisionId)||revisionId<1||
      typeof timestamp!=='string'||timestamp.length>40||!validTimestamp(timestamp)||
      !model||!licenseTitle||!licenseUrl)return null;
  return {page_id:id,title,page_key:key,source_url:pageUrl(host,key),
    latest_revision:{id:revisionId,timestamp},content_model:model,
    license:{title:licenseTitle,url:licenseUrl}};
}

function failure(error) {
  let kind='network_error';
  if(error instanceof ReaderError&&Object.hasOwn(errorMessages,error.kind))kind=error.kind;
  else if(error?.name==='AbortError'||error?.name==='TimeoutError')kind='timeout';
  const upstreamStatus=error instanceof ReaderError&&Number.isInteger(error.upstreamStatus)&&
    error.upstreamStatus>=100&&error.upstreamStatus<=599?error.upstreamStatus:null;
  return {kind,message:errorMessages[kind],...(upstreamStatus?{upstream_status:upstreamStatus}:{})};
}

function errorResult(error) {
  return {provider:'wikipedia',status:'error',retrieved_at:now(),error:failure(error)};
}

async function requestJson(url,json,{signal=AbortSignal.timeout(timeoutMs),mapRedirect,agent=userAgent}={}) {
  const request=()=>json(url,{signal,userAgent:agent,mapRedirect});
  return json===getJson?schedule(signal,request):request();
}

function currentPageLinkData(data) {
  const pages=data?.query?.pages;
  if(!Array.isArray(pages)||pages.length!==1)throw malformed();
  const page=pages[0];
  if(!page||typeof page!=='object'||Object.hasOwn(page,'missing')){
    throw new ReaderError('identity_mismatch',errorMessages.identity_mismatch);
  }
  const pageId=page.pageid;
  const namespace=page.ns;
  const title=safeText(page.title,300);
  const revisions=page.revisions;
  if(!Number.isSafeInteger(pageId)||pageId<1||!Number.isSafeInteger(namespace)||!title||
      !Array.isArray(revisions)||revisions.length!==1||!revisions[0]||typeof revisions[0]!=='object'||
      !Number.isSafeInteger(revisions[0].revid)||revisions[0].revid<1||
      !validTimestamp(revisions[0].timestamp))throw malformed();
  const props=page.pageprops;
  if(props!==undefined&&(!props||typeof props!=='object'||Array.isArray(props)))throw malformed();
  const qid=props?.wikibase_item;
  if(qid!==undefined&&(typeof qid!=='string'||!/^Q[1-9]\d*$/.test(qid)))throw malformed();
  return {page_id:pageId,namespace,title,revision_id:revisions[0].revid,
    revision_timestamp:revisions[0].timestamp,qid:qid??null};
}

async function readCurrentPageLinkData(host,title,json,signal) {
  const url=new URL(actionApiPath,`https://${host}`);
  url.search=new URLSearchParams({action:'query',titles:title,prop:'pageprops|revisions',
    ppprop:'wikibase_item',rvprop:'ids|timestamp',rvlimit:'1',format:'json',formatversion:'2'});
  return currentPageLinkData(await requestJson(url,json,{signal}));
}

function sameTitle(left,right) {
  const a=canonicalPageKey(left),b=canonicalPageKey(right);
  return Boolean(a&&b&&a===b);
}

function sameCurrentPage(left,right) {
  return left.page_id===right.page_id&&left.namespace===right.namespace&&
    sameTitle(left.title,right.title)&&left.revision_id===right.revision_id&&
    left.revision_timestamp===right.revision_timestamp&&left.qid===right.qid;
}

function pageMatchesCurrentLink(page,current) {
  return current.page_id===page.page_id&&
    sameTitle(current.title,page.title)&&sameTitle(current.title,page.page_key)&&
    current.revision_id===page.latest_revision.id;
}

function wikidataEntitySitelink(data,qid,site) {
  if(data?.error?.code==='no-such-entity'||
      data?.errors?.some(error=>error?.code==='no-such-entity'&&error.data?.id===qid)){
    throw new ReaderError('not_found','Wikidata did not find the linked item.');
  }
  const entity=data?.entities?.[qid];
  if(data?.success!==1||!entity||typeof entity!=='object'||Array.isArray(entity))throw malformed();
  if(entity.id!==qid||entity.type!=='item'){
    throw new ReaderError('identity_mismatch','Wikidata returned a different item.');
  }
  if(!Number.isSafeInteger(entity.lastrevid)||entity.lastrevid<1)throw malformed();
  const links=entity.sitelinks??{};
  if(!links||typeof links!=='object'||Array.isArray(links))throw malformed();
  const raw=links[site];
  if(raw===undefined)return {revision_id:entity.lastrevid,sitelink:null};
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.site!==site||!safeText(raw.title,300))throw malformed();
  return {revision_id:entity.lastrevid,sitelink:{site,title:raw.title}};
}

function unavailableLinkage(reason,error) {
  const result={status:'unavailable',reason};
  if(error){
    const detail=failure(error);
    const messages={invalid_input:'The optional linkage request was invalid.',
      busy:'The optional linkage check could not be queued.',timeout:'A source exceeded the time limit.',
      not_found:'A source did not return the requested item.',
      identity_mismatch:'A source returned an unexpected identity.',
      upstream_denied:'A source denied the request.',rate_limited:'A source rate limited the request.',
      upstream_error:'A source returned an unsuccessful response.',
      invalid_upstream_response:'A source returned an unexpected response.',
      response_too_large:'A source response exceeded the size limit.',
      dns_failed:'A source hostname could not be resolved.',network_error:'A source connection failed.',
      unsafe_url:'The optional linkage request was rejected as unsafe.'};
    detail.message=messages[detail.kind]??'The optional linkage check failed.';
    result.error=detail;
  }
  return result;
}

async function readWikidataLinkage(page,language,host,json,signal) {
  try {
    const first=await readCurrentPageLinkData(host,page.title,json,signal);
    if(!pageMatchesCurrentLink(page,first))return unavailableLinkage('page_changed');
    if(first.namespace!==0)return unavailableLinkage('unsupported_namespace');
    const site=`${language}wiki`;
    if(!first.qid){
      const last=await readCurrentPageLinkData(host,page.title,json,signal);
      return sameCurrentPage(first,last)?unavailableLinkage('no_item'):unavailableLinkage('page_changed');
    }
    const url=new URL(wikidataApi);
    url.search=new URLSearchParams({action:'wbgetentities',ids:first.qid,props:'info|sitelinks',
      sitefilter:site,format:'json',formatversion:'2'});
    const entity=wikidataEntitySitelink(await requestJson(url,json,{signal,agent:wikidataUserAgent}),first.qid,site);
    const last=await readCurrentPageLinkData(host,page.title,json,signal);
    if(!sameCurrentPage(first,last))return unavailableLinkage('page_changed');
    if(!entity.sitelink)return unavailableLinkage('no_sitelink');
    if(!sameTitle(entity.sitelink.title,first.title))return unavailableLinkage('sitelink_mismatch');
    return {status:'verified',scope:'stable_current_page_observation',qid:first.qid,
      wikipedia_revision:{id:first.revision_id,
        source_url:`https://${host}/w/index.php?oldid=${first.revision_id}`},
      wikidata_revision:{id:entity.revision_id,
        source_url:`https://www.wikidata.org/w/index.php?oldid=${entity.revision_id}`},
      sitelink:entity.sitelink,
      evidence:{pageprops_and_latest_revision_observed_together:true,
        sitelink_matches_page:true,page_state_unchanged_on_recheck:true}};
  }catch(error){
    const reason=error instanceof ReaderError&&error.kind==='not_found'?'item_unavailable':
      error instanceof ReaderError&&error.kind==='identity_mismatch'?'identity_mismatch':'upstream_error';
    return unavailableLinkage(reason,error);
  }
}

function readStatus(baseStatus,linkage) {
  return baseStatus==='ok'&&(!linkage||linkage.status==='verified')?'ok':'partial';
}

export async function searchWikipedia(input={},json=getJson) {
  try {
    const {query,language='en',limit=5}=input??{};
    const host=languageHost(language);
    const q=cleanSearchInput(query,200);
    if(!host||!q||!Number.isInteger(limit)||limit<1||limit>maxLimit||typeof json!=='function')throw invalidInput();
    const url=new URL(`https://${host}${apiPath}/search/page`);
    url.search=new URLSearchParams({q,limit:String(limit)});
    const data=await requestJson(url,json);
    if(!data||typeof data!=='object'||!Array.isArray(data.pages)||data.pages.length>100)throw malformed();
    const results=[];
    const seen=new Set();
    let invalidCount=0;
    let truncated=data.pages.length>limit;
    for(const item of data.pages){
      const result=resultPage(item,host);
      if(!result||seen.has(result.page_id)){
        invalidCount++;
        continue;
      }
      seen.add(result.page_id);
      if(results.length<limit)results.push(result);
      else truncated=true;
    }
    if(data.pages.length&&!results.length)throw malformed();
    return {provider:'wikipedia',status:invalidCount||truncated?'partial':results.length?'ok':'empty',
      retrieved_at:now(),language,limit,candidate_count:data.pages.length,returned_count:results.length,
      invalid_count:invalidCount,limit_reached:results.length===limit,truncated,results};
  } catch(error) {
    return errorResult(error);
  }
}

function leadExcerpt(html,page,host){
  if(typeof html!=='string'||page.content_model!=='wikitext'||!excerptLicense.test(page.license.url))return null;
  const doc=parseDocument(html);
  const sections=DomUtils.findAll(node=>node.name==='section'&&node.attribs?.['data-mw-section-id']!==undefined,doc.children);
  let container=doc;
  if(sections.length){
    container=sections.find(node=>node.attribs['data-mw-section-id']==='0');
    if(!container)return null;
  }else{
    container=DomUtils.findOne(node=>node.name==='div'&&node.attribs?.class?.split(/\s+/).includes('mw-parser-output'),doc.children)??doc;
  }
  const classes=node=>node.attribs?.class?.split(/\s+/)??[];
  const isParserError=node=>classes(node).some(name=>['error','mw-error','mw-ext-cite-error'].includes(name));
  const paragraphs=[];
  for(const node of container.children){
    if(/^h[1-6]$/.test(node.name)||classes(node).includes('mw-heading'))break;
    if(node.name==='p'&&!isParserError(node))paragraphs.push(node);
  }
  for(const node of DomUtils.findAll(node=>['figure','script','style','blockquote','q'].includes(node.name)||
       isParserError(node)||(node.name==='sup'&&classes(node).includes('reference')),paragraphs)){
    DomUtils.removeElement(node);
  }
  const text=paragraphs.map(node=>DomUtils.textContent(node).replace(/\s+/gu,' ').trim()).filter(Boolean).join('\n\n');
  if(!text)return null;
  const revision=new URL('/w/index.php','https://'+host);
  revision.searchParams.set('oldid',String(page.latest_revision.id));
  const history=new URL('/w/index.php','https://'+host);
  history.search=new URLSearchParams({title:page.page_key,action:'history'}).toString();
  return {text:text.slice(0,maxExcerptChars).toWellFormed(),truncated:text.length>maxExcerptChars,
    representation:'plain_text_lead_excerpt',source_url:revision.href,attribution:{title:page.title,
      article_url:page.source_url,contributors_url:history.href,license:page.license}};
}

function parsedLeadHtml(data,page){
  const parsed=data?.parse;
  if(!parsed||!Number.isSafeInteger(parsed.pageid)||!Number.isSafeInteger(parsed.revid)||
      typeof parsed.title!=='string'||typeof parsed.text!=='string')throw malformed();
  if(parsed.pageid!==page.page_id||parsed.title!==page.title||parsed.revid!==page.latest_revision.id){
    throw new ReaderError('identity_mismatch',errorMessages.identity_mismatch);
  }
  return parsed.text;
}

function titleNormalizationTarget(url,route,status,location) {
  // These MediaWiki routes distinguish server title normalization (301) from wiki redirects (307).
  if(status!==301||typeof location!=='string'||location.length>2048)return null;
  try{
    const target=new URL(location,url);
    const prefix=apiPath+'/page/';
    const suffix='/'+route;
    if(target.origin!==url.origin||target.username||target.password||target.hash||
        (target.search&&target.search!==url.search)||
        !target.pathname.startsWith(prefix)||!target.pathname.endsWith(suffix))return null;
    const segment=target.pathname.slice(prefix.length,-suffix.length);
    if(!segment||segment.includes('/'))return null;
    const requestedKey=canonicalPageKey(decodeURIComponent(segment));
    if(!requestedKey||!cleanSearchInput(requestedKey,500)||requestedKey.includes('#'))return null;
    const canonical=new URL(prefix+encodeURIComponent(requestedKey)+suffix,url);
    canonical.search=url.search;
    if(canonical.href===url.href)return null;
    return {url:canonical,key:requestedKey};
  }catch{return null;}
}

export async function readWikipediaPage(input={},json=getJson) {
  try {
    const {title,language='en',include_excerpt=false,include_wikidata_linkage=false}=input??{};
    const host=languageHost(language);
    const pageTitle=cleanSearchInput(title,255);
    if(!host||!pageTitle||pageTitle.includes('#')||typeof include_excerpt!=='boolean'||
        typeof include_wikidata_linkage!=='boolean'||typeof json!=='function')throw invalidInput();
    const route='bare';
    let requestedKey=canonicalPageKey(pageTitle);
    if(!requestedKey)throw invalidInput();
    const url=new URL(`https://${host}${apiPath}/page/${encodeURIComponent(requestedKey)}/${route}`);
    const signal=AbortSignal.timeout(timeoutMs);
    let target;
    const normalizationRedirect=new ReaderError('invalid_upstream_response','Wikipedia normalized the page title.',301);
    const mapRedirect=(status,location)=>{
      target=titleNormalizationTarget(url,route,status,location);
      return target?normalizationRedirect:new ReaderError('invalid_upstream_response',errorMessages.invalid_upstream_response,status);
    };
    let data;
    try{data=await requestJson(url,json,{signal,mapRedirect});}
    catch(error){
      if(error!==normalizationRedirect)throw error;
      requestedKey=target.key;
      data=await requestJson(target.url,json,{signal});
    }
    const page=pageMetadata(data,host);
    if(!page)throw malformed();
    if(canonicalPageKey(page.page_key)!==requestedKey){
      throw new ReaderError('identity_mismatch',errorMessages.identity_mismatch);
    }
    const linkage=include_wikidata_linkage?
      await readWikidataLinkage(page,language,host,json,signal):null;
    const linkageField=linkage?{wikidata_linkage:linkage}:{};
    if(!include_excerpt)return {provider:'wikipedia',status:readStatus('ok',linkage),retrieved_at:now(),language,...page,...linkageField};
    if(page.content_model!=='wikitext'||!excerptLicense.test(page.license.url)){
      return {provider:'wikipedia',status:readStatus('partial',linkage),retrieved_at:now(),language,...page,...linkageField,
        excerpt:null,excerpt_status:'unavailable'};
    }
    const parseUrl=new URL(actionApiPath,`https://${host}`);
    parseUrl.search=new URLSearchParams({action:'parse',oldid:String(page.latest_revision.id),section:'0',
      prop:'text|revid',format:'json',formatversion:'2'});
    const parsed=await requestJson(parseUrl,json,{signal});
    const excerpt=leadExcerpt(parsedLeadHtml(parsed,page),page,host);
    return {provider:'wikipedia',status:readStatus(excerpt?'ok':'partial',linkage),retrieved_at:now(),language,...page,...linkageField,
      excerpt,excerpt_status:excerpt?'ok':'unavailable'};
  } catch(error) {
    return errorResult(error);
  }
}
