import {getJson, pace, ReaderError} from './network.mjs';

const endpoint='https://www.wikidata.org/w/api.php';
const userAgent='ResearchHubMCP-Wikidata/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const timeoutMs=15_000;
const maxLanguages=5;
const maxSites=10;
const maxLabelChars=300;
const maxDescriptionChars=500;
const maxSitelinkTitleChars=300;
const cc0={name:'CC0 1.0 Universal',url:'https://creativecommons.org/publicdomain/zero/1.0/'};
const schedule=pace(1100);

const invalidInput=()=>new ReaderError('invalid_input',
  'Supply an exact Wikidata item ID, up to five language codes, and up to ten sitelink site IDs.');
const malformed=()=>new ReaderError('invalid_upstream_response','Wikidata returned an unexpected entity response.');

function stringList(list,max,pattern){
  if(!Array.isArray(list)||list.length<1||list.length>max||
      list.some(item=>typeof item!=='string'||item.length>48||!pattern.test(item)))return null;
  const normalized=list.map(item=>item.toLowerCase());
  return new Set(normalized).size===normalized.length?normalized:null;
}

function plainObject(value){
  return value!==null&&typeof value==='object'&&!Array.isArray(value);
}

function responseMap(value){
  if(value===undefined)return {};
  if(plainObject(value))return value;
  if(Array.isArray(value)&&value.length===0)return {};
  throw malformed();
}

function localizedValues(raw,languages,maxChars){
  const values=responseMap(raw);
  const output=[];
  for(const language of languages){
    const entry=values[language];
    if(entry===undefined)continue;
    if(!plainObject(entry)||entry.language!==language||typeof entry.value!=='string'||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(entry.value))throw malformed();
    const text=entry.value.replace(/\s+/gu,' ').trim();
    if(!text)continue;
    output.push({language,text:text.slice(0,maxChars).toWellFormed(),truncated:text.length>maxChars});
  }
  return output;
}

function sitelinkValues(raw,sites){
  const values=responseMap(raw);
  const output=[];
  for(const site of sites){
    const entry=values[site];
    if(entry===undefined)continue;
    if(!plainObject(entry)||entry.site!==site||typeof entry.title!=='string'||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(entry.title))throw malformed();
    const title=entry.title.replace(/\s+/gu,' ').trim();
    if(!title)throw malformed();
    output.push({site,title:title.slice(0,maxSitelinkTitleChars).toWellFormed(),
      truncated:title.length>maxSitelinkTitleChars});
  }
  return output;
}

function entityRecord(data,qid,languages,sites){
  const errors=Array.isArray(data?.errors)?data.errors:[];
  if(errors.some(error=>error?.code==='no-such-entity'&&error.data?.id===qid))
    throw new ReaderError('not_found','Wikidata did not find this item.');
  const warnings=Array.isArray(data?.warnings)?data.warnings:[];
  if(warnings.some(warning=>warning?.code==='unrecognizedvalues'&&
      ['languages','sitefilter'].includes(warning.params?.[0]?.plaintext)))throw invalidInput();
  if(data?.success!==1||!plainObject(data.entities))throw malformed();
  const entity=data.entities[qid];
  if(!plainObject(entity))throw new ReaderError('not_found','Wikidata did not find this item.');
  if(Object.hasOwn(entity,'missing'))throw new ReaderError('not_found','Wikidata did not find this item.');
  if(entity.id!==qid||entity.type!=='item'){
    throw new ReaderError('identity_mismatch','Wikidata returned a different item ID.');
  }
  if(!Number.isSafeInteger(entity.lastrevid)||entity.lastrevid<1||
      typeof entity.modified!=='string'||!Number.isFinite(Date.parse(entity.modified)))throw malformed();
  const labels=localizedValues(entity.labels,languages,maxLabelChars);
  const descriptions=localizedValues(entity.descriptions,languages,maxDescriptionChars);
  const sitelinks=sitelinkValues(entity.sitelinks,sites);
  const truncated=[...labels,...descriptions,...sitelinks].some(value=>value.truncated);
  const missing={
    labels:languages.filter(language=>!labels.some(value=>value.language===language)),
    descriptions:languages.filter(language=>!descriptions.some(value=>value.language===language)),
    sitelinks:sites.filter(site=>!sitelinks.some(value=>value.site===site)),
  };
  return {source:'wikidata',status:truncated||Object.values(missing).some(items=>items.length)?'partial':'ok',qid,
    source_url:`https://www.wikidata.org/wiki/${qid}`,retrieved_at:new Date().toISOString(),
    revision_id:entity.lastrevid,revision_url:`https://www.wikidata.org/w/index.php?oldid=${entity.lastrevid}`,
    modified_at:entity.modified,
    license:cc0,labels,descriptions,sitelinks,missing};
}

export async function readWikidataEntity(input={},json=getJson){
  const {qid,languages=['en','ja'],sites=['enwiki','jawiki']}=input??{};
  const normalizedLanguages=stringList(languages,maxLanguages,/^[a-z0-9]{2,24}(?:-[a-z0-9]{1,12})*$/i);
  const normalizedSites=stringList(sites,maxSites,/^[a-z0-9]+(?:_[a-z0-9]+)*$/i);
  if(typeof qid!=='string'||!/^Q[1-9][0-9]{0,19}$/.test(qid)||
      !normalizedLanguages||!normalizedSites||typeof json!=='function')throw invalidInput();

  const url=new URL(endpoint);
  url.search=new URLSearchParams({action:'wbgetentities',ids:qid,
    props:'info|labels|descriptions|sitelinks',languages:normalizedLanguages.join('|'),
    sitefilter:normalizedSites.join('|'),format:'json',formatversion:'2',errorformat:'raw'});
  const signal=AbortSignal.timeout(timeoutMs);
  const request=()=>json(url,{signal,userAgent});
  const data=await (json===getJson?schedule(signal,request):request());
  return entityRecord(data,qid,normalizedLanguages,normalizedSites);
}
