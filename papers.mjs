import { DomUtils, parseDocument } from 'htmlparser2';
import { getBytes, getJson, pace, ReaderError, safeUrl } from './network.mjs';
import { arxivId, parseArxivFeed } from './arxiv.mjs';
import { readEuropePmcRelations } from './europe-pmc-relations.mjs';
import { readLicensedPaper } from './licensed-paper.mjs';

const crossrefUrl = 'https://api.crossref.org/works';
const europePmcUrl = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const dataciteUrl = 'https://api.datacite.org/dois';
const openAlexUrl = 'https://api.openalex.org/works';
const openAlexFields = 'id,doi,title,publication_year,primary_location,type,cited_by_count,authorships,is_retracted';
const openAlexCitationFields = 'id,doi,referenced_works,cited_by_count';
const openAlexWorkUrl = /^https:\/\/openalex\.org\/W[1-9]\d{0,19}$/;
const openAlexLookupId = /^(?:https:\/\/openalex\.org\/)?(W[1-9]\d{0,19})$/i;
const openAlexPmid = /^https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/([1-9]\d{0,15})\/?$/i;
const openAlexPmcid = /^https:\/\/(?:www\.ncbi\.nlm\.nih\.gov\/pmc|pmc\.ncbi\.nlm\.nih\.gov)\/articles\/(?:PMC)?([1-9]\d{0,15})\/?$/i;
const dataciteFields = 'doi,titles,creators,publicationYear,types,publisher,state';
const dataciteResourceTypes = new Map([['dataset','Dataset'],['software','Software']]);
const dataciteRelationTypes = new Set(['IsSupplementTo','IsSupplementedBy','IsPartOf','HasPart','IsVersionOf','IsNewVersionOf']);
const dataciteIdentifierTypes = new Set([
  'ARK','arXiv','bibcode','CSTR','DOI','EAN13','EISSN','Handle','IGSN','ISBN','ISSN','ISTC','LISSN',
  'LSID','PMID','PURL','RAiD','RRID','SWHID','UPC','URL','URN','w3id',
]);
const dataciteUrlIdentifierTypes = new Set(['URL','PURL','w3id']);
const maxDataciteRelations = 20;
const arxivUrl = 'https://export.arxiv.org/api/query';
const identityKeys = ['doi','pmid','arxiv'];
export const maxArxivStart = 1000;
const pmidPattern = /^[1-9]\d{0,15}$/;
const pmcidPattern = /^PMC[1-9]\d{0,15}$/i;
const bad = () => new ReaderError('invalid_upstream_response','The source returned an unexpected response.');
const mismatch = () => new ReaderError('identity_mismatch','The source returned a different or conflicting identifier.');
const missing = () => new ReaderError('not_found','The source did not return this bibliographic record.');
const now = () => new Date().toISOString();
const list = value => Array.isArray(value) ? value : [];
const clip = (value,max=300) => typeof value==='string' ? value.replace(/\s+/g,' ').trim().slice(0,max)||null : null;
const clean = value => typeof value==='string' ? clip(DomUtils.textContent(parseDocument(value)),1000) : null;
function crossrefDate(value,kind) {
  for(const parts of list(value?.['date-parts'])){
    if(!Array.isArray(parts)||parts.length<1||parts.length>3||!parts.every(Number.isInteger))continue;
    const [year,month,day]=parts;
    if(year<1||year>9999||(month!==undefined&&(month<1||month>12)))continue;
    const leap=year%4===0&&(year%100!==0||year%400===0);
    const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
    if(day!==undefined&&(day<1||day>days[month-1]))continue;
    return {kind,parts:parts.slice()};
  }
  return null;
}

function canonicalDoi(input) {
  if(typeof input!=='string'||input.length>200||!/^10\.\d{4,9}\/[^\s\\\u0000-\u001f\u007f]+$/i.test(input))return null;
  if(input.split('/').some(part=>!part||part==='.'||part==='..'))return null;
  return input.toLowerCase();
}
const encodedDoi = doi => doi.split('/').map(encodeURIComponent).join('/');
const europePmcRecordUrl = pmid => 'https://europepmc.org/article/MED/'+pmid;

function failure(error) {
  if(error instanceof ReaderError)return {kind:error.kind,message:error.message,...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})};
  if(error?.name==='AbortError'||error?.name==='TimeoutError')return {kind:'timeout',message:'The provider exceeded the time limit.'};
  return {kind:'invalid_upstream_response',message:'The provider response could not be processed.'};
}

const refType = value => String(value??'').toLowerCase().replace(/[\s_-]+/g,'');
const noticeKinds = new Map([
  ['retraction','retraction'],['retractionin','retraction'],['retractionof','retraction'],
  ['correction','correction'],['correctionin','correction'],['correctionof','correction'],
  ['erratum','correction'],['erratumin','correction'],['erratumfor','correction'],
  ['expressionofconcern','expression_of_concern'],['expressionofconcernin','expression_of_concern'],['expressionofconcernfor','expression_of_concern'],
]);
const crossmarkAdditionalKinds = new Map([
  ['corrigendum','correction'],['partialretraction','partial_retraction'],['withdrawal','withdrawal'],
  ['removal','removal'],['addendum','addendum'],['clarification','clarification'],
  ['newedition','new_edition'],['newversion','new_version'],
]);
const noticePriority = [['retraction','retracted'],['withdrawal','withdrawn'],['removal','removed'],
  ['partial_retraction','partially_retracted'],['expression_of_concern','expression_of_concern'],['correction','corrected']];
function editorial(notices, publicationTypes=[], statusNotices=notices) {
  const applied=statusNotices.filter(entry=>entry.direction==='about_record');
  const status=publicationTypes.some(type=>refType(type)==='retractedpublication')?'retracted':
    noticePriority.find(([kind])=>applied.some(entry=>entry.kind===kind))?.[1]??'unknown';
  return {status,notices:notices.slice(0,20),notices_truncated:notices.length>20,publication_types:publicationTypes};
}

function crossrefStatusNotices(notices) {
  const outgoingRetractions=new Set();
  const outgoingFromRetractionWatch=new Set();
  for(const notice of notices){
    if(notice.direction!=='issued_by_record'||notice.kind!=='retraction'||!notice.doi) continue;
    outgoingRetractions.add(notice.doi);
    if(notice.source==='retraction-watch') outgoingFromRetractionWatch.add(notice.doi);
  }
  // Preserve both assertions in the result. Only a one-sided Retraction Watch report resolves a mirrored pair.
  return notices.filter(notice=>notice.direction!=='about_record'||notice.kind!=='retraction'||
    !outgoingRetractions.has(notice.doi)||
    (notice.source==='retraction-watch'&&!outgoingFromRetractionWatch.has(notice.doi)));
}

function crossrefRecord(item,{includeUpdateSource=false}={}) {
  const doi=canonicalDoi(item?.DOI);
  if(!doi)throw bad();
  const notices=[];
  for(const [key,direction] of [['updated-by','about_record'],['update-to','issued_by_record']]){
    for(const update of list(item[key])){
      const type=clip(update?.['update-type']??update?.type,80);
      const normalized=refType(type);
      const kind=noticeKinds.get(normalized)??(includeUpdateSource?crossmarkAdditionalKinds.get(normalized):null);
      if(kind)notices.push({kind,type,direction,doi:canonicalDoi(update?.DOI??update?.doi),pmid:null,
        source:['publisher','retraction-watch'].includes(update?.source)?update.source:null,
        ...(includeUpdateSource?{
          notice_date:crossrefDate(update?.updated,'published'),
        }:{})});
    }
  }
  const publication_dates=[];
  for(const key of ['published','published-online','published-print','issued']){
    for(const parts of list(item[key]?.['date-parts'])){
      if(!Array.isArray(parts)||parts.length<1||parts.length>3||!parts.every(Number.isInteger))continue;
      const [year,month,day]=parts;
      if(year<1||year>9999||(month!==undefined&&(month<1||month>12))||(day!==undefined&&(day<1||day>31)))continue;
      publication_dates.push({kind:key,parts:parts.slice()});
    }
  }
  return record({
    source:'crossref',source_url:'https://doi.org/'+encodedDoi(doi),ids:{doi,pmid:null},
    title:clean(list(item.title)[0]),journal:clean(list(item['container-title'])[0]),
    authors:list(item.author).map(a=>clip(a?.name||[a?.given,a?.family].filter(v=>typeof v==='string').join(' '),150)).filter(Boolean),
    publication_dates,editorial:editorial(
      includeUpdateSource?notices:notices.map(({source,...notice})=>notice),
      clip(item.type,80)?[clip(item.type,80)]:[],
      crossrefStatusNotices(notices),
    ),
    ...(includeUpdateSource?{metadata_deposited_date:crossrefDate(item.deposited,'deposited')}:{})
  });
}

function crossrefDepositedReferences(item,doi,sourceUrl) {
  const rows=Array.isArray(item.reference)?item.reference:null;
  const rawCount=item['reference-count'];
  const reported=Number.isSafeInteger(rawCount)&&rawCount>=0?rawCount:null;
  const ids=new Map();
  let missing=0,invalid=0,duplicates=0;
  for(const row of rows??[]){
    if(!row||typeof row!=='object'||Array.isArray(row)){
      invalid++;
      continue;
    }
    if(row.DOI===undefined||row.DOI===null||row.DOI===''){
      missing++;
      continue;
    }
    const id=canonicalDoi(row.DOI);
    if(!id){
      invalid++;
      continue;
    }
    const value=row['doi-asserted-by'];
    const origin=value==='publisher'||value==='crossref'?value:'unknown';
    if(ids.has(id)){
      duplicates++;
      ids.get(id).add(origin);
    }else{
      ids.set(id,new Set([origin]));
    }
  }
  const limit=10;
  const unlisted=(reported===null||!rows)?null:Math.max(0,reported-rows.length);
  let status='ok';
  if(!rows)status=item.reference!==undefined?'invalid':reported===0?'empty':'missing';
  else if(rows.length===0&&reported===0)status='empty';
  else if(missing||invalid||reported!==rows.length)status='partial';
  return {status,source:'crossref',source_url:sourceUrl,retrieved_at:now(),doi,direction:'outgoing',
    coverage:'crossref_reference_dois',provider_reported_count:reported,records_received:rows?.length??null,
    unlisted_records:unlisted,missing_doi_rows:rows?missing:null,invalid_rows:rows?invalid:null,
    duplicate_doi_rows:rows?duplicates:null,unique_doi_count:rows?ids.size:null,
    limit,truncated:ids.size>limit,references:[...ids].slice(0,limit).map(([id,origins])=>({
      doi:id,doi_url:'https://doi.org/'+encodedDoi(id),doi_asserted_by:[...origins],
    }))};
}

function dataciteRecord(item) {
  const a=item?.attributes;
  const doi=canonicalDoi(item?.id);
  if(item?.type!=='dois'||!doi||canonicalDoi(a?.doi)!==doi)throw mismatch();
  if(a.state==='registered'||a.state==='draft'){
    throw new ReaderError('not_found','DataCite did not supply public metadata for this DOI.');
  }
  if(a.state!=='findable')throw bad();
  const year=a.publicationYear;
  const titles=list(a.titles);
  return record({
    source:'datacite',source_url:'https://doi.org/'+encodedDoi(doi),ids:{doi,pmid:null},
    title:clean(titles.find(title=>!title?.titleType&&typeof title?.title==='string')?.title??titles[0]?.title),
    journal:null,publisher:clip(typeof a.publisher==='string'?a.publisher:a.publisher?.name),
    resource_type:clip(a.types?.resourceTypeGeneral,80),
    authors:list(a.creators).map(creator=>clip(creator?.name,150)).filter(Boolean),
    publication_dates:Number.isInteger(year)&&year>=1&&year<=9999?[{kind:'publication_year',parts:[year]}]:[],
    editorial:editorial([]),
  });
}

function openAlexRecord(item,{withExternalIds=false}={}) {
  const source_url=item?.id;
  if(typeof source_url!=='string'||!openAlexWorkUrl.test(source_url))throw bad();
  const rawDoi=typeof item.doi==='string'&&item.doi.startsWith('https://doi.org/')?item.doi.slice('https://doi.org/'.length):null;
  const ids={doi:canonicalDoi(rawDoi),pmid:null};
  if(withExternalIds){
    const pmcid=openAlexPmcid.exec(typeof item.ids?.pmcid==='string'?item.ids.pmcid:'')?.[1];
    ids.pmid=openAlexPmid.exec(typeof item.ids?.pmid==='string'?item.ids.pmid:'')?.[1]??null;
    ids.pmcid=pmcid?'PMC'+pmcid:null;
    ids.openalex=source_url.slice('https://openalex.org/'.length);
    if(item.ids?.doi!==undefined&&item.ids.doi!==null){
      const indexedDoi=typeof item.ids.doi==='string'?canonicalDoi(item.ids.doi.replace(/^https:\/\/doi\.org\//,'')):null;
      if(!indexedDoi||indexedDoi!==ids.doi)throw mismatch();
    }
  }
  const year=item.publication_year;
  const venue=item.primary_location?.source;
  const notices=editorial([]);
  if(item.is_retracted===true)notices.status='retracted';
  return record({
    source:'openalex',source_url,ids,
    title:clean(item.title),journal:venue?.type==='journal'?clean(venue.display_name):null,
    venue:clean(venue?.display_name),work_type:clip(item.type,80),
    cited_by_count:Number.isSafeInteger(item.cited_by_count)&&item.cited_by_count>=0?item.cited_by_count:null,
    authors:list(item.authorships).map(entry=>clip(entry?.author?.display_name,150)).filter(Boolean),
    publication_dates:Number.isInteger(year)&&year>=1&&year<=9999?[{kind:'publication_year',parts:[year]}]:[],
    editorial:notices,
  });
}

async function readOpenAlexCitations({work,limit=4,page,signal},request) {
  const targetUrl='https://openalex.org/'+work;
  let endpointUrl;
  const errorResult=error=>({status:'error',provider:'openalex',relation:'citations',
    ...(endpointUrl?{source_url:endpointUrl}:{}),
    target:{source:'openalex',id:work,source_url:targetUrl},retrieved_at:now(),error:failure(error)});
  try{
    if(!/^W[1-9]\d{0,19}$/.test(work)||!Number.isSafeInteger(limit)||limit<1||limit>8||
        (page!==undefined&&(!Number.isSafeInteger(page)||page<1||page>1000))||typeof request!=='function'){
      throw new ReaderError('invalid_input','Supply an OpenAlex work ID, a citation limit from 1 to 8 and a page from 1 to 1000.');
    }
    const params={filter:'cites:'+work,per_page:String(limit),select:openAlexCitationFields};
    if(page!==undefined)params.page=String(page);
    const url=new URL(openAlexUrl);
    url.search=new URLSearchParams(params).toString();
    endpointUrl=url.href;
    const data=await request(url,{signal});
    const rows=data?.results;
    const total=data?.meta?.count;
    const provider_timed_out=data?.meta?.timed_out===true;
    if(!Array.isArray(rows)||rows.length>limit||!Number.isSafeInteger(total)||total<rows.length)throw bad();
    const selectedPage=page??1;
    const offset=(selectedPage-1)*limit;
    const expectedCount=Math.max(0,Math.min(limit,total-offset));
    if(rows.length>expectedCount)throw bad();

    const items=[];
    const sourceIds=new Set();
    let invalid_count=0;
    let unverified_count=0;
    for(const row of rows){
      if(typeof row?.id!=='string'||!openAlexWorkUrl.test(row.id)){
        invalid_count++;
        continue;
      }
      const sourceId=row.id.slice('https://openalex.org/'.length);
      if(sourceId===work||!Array.isArray(row.referenced_works)){
        invalid_count++;
        continue;
      }
      if(!row.referenced_works.includes(targetUrl)){
        unverified_count++;
        continue;
      }
      const citing=openAlexRecord(row);
      if(sourceIds.has(sourceId)){
        invalid_count++;
        continue;
      }
      sourceIds.add(sourceId);
      items.push({source_id:sourceId,source_url:citing.source_url,target_id:work,
        doi:citing.ids.doi,cited_by_count:citing.cited_by_count});
    }
    const truncated=provider_timed_out||total>offset+rows.length;
    const status=provider_timed_out?'partial':total===0||(expectedCount===0&&rows.length===0)?'empty':
      truncated||rows.length<expectedCount||invalid_count||unverified_count?'partial':'ok';
    return {status,provider:'openalex',relation:'citations',
      source_url:endpointUrl,target:{source:'openalex',id:work,source_url:targetUrl},total,limit,
      returned_count:items.length,invalid_count,unverified_count,truncated,provider_timed_out,
      ...(page!==undefined?{page,next_page:page<1000&&rows.length===limit&&offset+rows.length<total?page+1:null}:{}),
      items,retrieved_at:now()};
  }catch(error){return errorResult(error);}
}

function dataciteArxivIdentifier(value) {
  if(arxivId(value))return true;
  const match=/^https:\/\/arxiv\.org\/(abs|pdf|html)\/([^?#]+)$/.exec(value);
  if(!match)return false;
  const [,format,id]=match;
  const articleId=format==='pdf'?id.replace(/\.pdf$/,''):id;
  return !articleId.includes(':')&&Boolean(arxivId(articleId));
}

function dataciteRelatedIdentifiers(sourceDoi, rows) {
  const result={source:'datacite',source_doi:sourceDoi,direction:'source_to_related',
    status:'empty',reported_count:null,invalid_count:0,out_of_scope_count:0,truncated:false,items:[]};
  if(!Array.isArray(rows)){
    result.status=rows===undefined?'missing':'invalid';
    return result;
  }
  result.reported_count=rows.length;
  for(const row of rows){
    const {relationType,relatedIdentifierType,relatedIdentifier}=row??{};
    if(typeof relationType!=='string'||!/^[A-Z][A-Za-z]{0,59}$/.test(relationType)){
      result.invalid_count++;
      continue;
    }
    if(!dataciteRelationTypes.has(relationType)){
      result.out_of_scope_count++;
      continue;
    }
    if(!dataciteIdentifierTypes.has(relatedIdentifierType)||
       typeof relatedIdentifier!=='string'||!relatedIdentifier||relatedIdentifier.length>2048||
       /[\s\\\p{C}]/u.test(relatedIdentifier)){
      result.invalid_count++;
      continue;
    }
    const doi=relatedIdentifierType==='DOI'?canonicalDoi(relatedIdentifier):null;
    if((relatedIdentifierType==='DOI'&&(!doi||doi===sourceDoi))||
       (relatedIdentifierType==='PMID'&&!pmidPattern.test(relatedIdentifier))||
       (relatedIdentifierType==='arXiv'&&!dataciteArxivIdentifier(relatedIdentifier))||
       (dataciteUrlIdentifierTypes.has(relatedIdentifierType)&&
        (!safeUrl(relatedIdentifier)||relatedIdentifier.includes('#')))){
      result.invalid_count++;
      continue;
    }
    if(result.items.length===maxDataciteRelations){
      result.truncated=true;
      continue;
    }
    result.items.push({relation_type:relationType,identifier:relatedIdentifier,identifier_type:relatedIdentifierType});
  }
  if(result.truncated||result.invalid_count)result.status='partial';
  else if(result.items.length)result.status='ok';
  else if(result.out_of_scope_count)result.status='out_of_scope';
  return result;
}

function europePmcId(item) {
  const pmid=item?.id;
  if(item?.source!=='MED'||typeof pmid!=='string'||!pmidPattern.test(pmid)||
     (item.pmid!==undefined&&item.pmid!==pmid))throw mismatch();
  return pmid;
}

const isBook=item=>list(item.pubTypeList?.pubType).some(type=>['book','bookchapter'].includes(refType(type)));

function europePmcRecord(item,pmid,{withPmcid=false}={}) {
  const notices=[];
  for(const update of list(item.commentCorrectionList?.commentCorrection)){
    const type=clip(update?.type,80);
    const normalized=refType(type);
    const kind=noticeKinds.get(normalized);
    if(kind)notices.push({
      kind,type,direction:normalized.endsWith('in')?'about_record':'issued_by_record',
      doi:null,pmid:update?.source==='MED'&&typeof update.id==='string'&&pmidPattern.test(update.id)?update.id:null,
    });
  }
  const publication_dates=[
    ['journal_issue',item.journalInfo?.dateOfPublication],
    ['electronic',item.electronicPublicationDate],
    ['provider_first_publication',item.firstPublicationDate],
  ].flatMap(([kind,date])=>{const value=clip(date,100);return value?[{kind,value}]:[];});
  const authors=list(item.authorList?.author).map(a=>clip(a?.collectiveName||a?.fullName||
    [a?.firstName,a?.lastName].filter(v=>typeof v==='string').join(' '),150)).filter(Boolean);
  const ids={pmid,doi:canonicalDoi(item.doi)};
  if(withPmcid)ids.pmcid=typeof item.pmcid==='string'&&pmcidPattern.test(item.pmcid)?item.pmcid.toUpperCase():null;
  return record({
    source:'europe_pmc',source_url:europePmcRecordUrl(pmid),ids,
    title:clean(item.title),journal:clean(item.journalInfo?.journal?.title??item.journalTitle),
    authors,publication_dates,
    editorial:editorial(notices,list(item.pubTypeList?.pubType).map(type=>clip(type,100)).filter(Boolean)),
  });
}

function record(fields) {
  const {authors,publication_dates}=fields;
  const missing_fields=['title','journal'].filter(key=>!fields[key]);
  if(!authors.length)missing_fields.push('authors');
  if(!publication_dates.length)missing_fields.push('publication_dates');
  for(const key of ['doi','pmid'])if(!fields.ids[key])missing_fields.push(key);
  if(Object.hasOwn(fields.ids,'pmcid')&&!fields.ids.pmcid)missing_fields.push('pmcid');
  return {...fields,authors:authors.slice(0,50),authors_truncated:authors.length>50,missing_fields,retrieved_at:now()};
}

function arxivRecord(item) {
  return record({
    source:'arxiv',source_url:'https://arxiv.org/abs/'+item.id,
    ids:{doi:canonicalDoi(item.doi),pmid:null,arxiv:item.base},
    arxiv_version:item.version,arxiv_versioned_id:item.id,
    title:item.title,journal:item.journal,authors:item.authors,
    publication_dates:[['published',item.published],['updated',item.updated]]
      .flatMap(([kind,value])=>value?[{kind,value}]:[]),
    editorial:editorial([]),
  });
}

function groupRecords(records) {
  const groups=[];
  for(const record of records){
    const matches=groups.filter(group=>identityKeys.some(k=>group.ids[k]&&group.ids[k]===record.ids[k]));
    const conflicts=matches.some(group=>identityKeys.some(k=>group.ids[k]&&record.ids[k]&&group.ids[k]!==record.ids[k]));
    if(conflicts||matches.length>1){
      for(const group of matches)group.identity_conflict=true;
      groups.push({ids:{...record.ids},records:[record],identity_conflict:true});
    }else if(matches.length===1){
      const group=matches[0];
      for(const key of ['doi','pmid'])group.ids[key]??=record.ids[key];
      if(record.ids.arxiv)group.ids.arxiv??=record.ids.arxiv;
      group.records.push(record);
    }else groups.push({ids:{...record.ids},records:[record],identity_conflict:false});
  }
  return groups;
}

export function createPaperClient({json=getJson,bytes=getBytes,arxivEnabled=process.env.RESEARCH_HUB_ARXIV_ENABLED==='1',
  intervals={crossref:1100,europe_pmc:1100}}={}) {
  const crossref=pace(intervals.crossref);
  const europePmc=pace(intervals.europe_pmc);
  const datacite=pace(intervals.datacite??1100);
  const openAlex=pace(intervals.openalex??1100);
  const arxiv=pace(intervals.arxiv??3100,{waitAfterRequest:true});

  async function queryArxiv(query,signal) {
    if(!arxivEnabled)throw new ReaderError('not_configured','Enable arXiv on a single controlled reader before using it.');
    const url=new URL(arxivUrl);
    url.search=new URLSearchParams(query).toString();
    return parseArxivFeed(await arxiv(signal,()=>bytes(url,{signal,accept:'application/atom+xml'})));
  }

  async function searchEuropePmc(term,limit,signal) {
    const url=new URL(europePmcUrl);
    url.search=new URLSearchParams({query:term+' AND SRC:MED',format:'json',resultType:'core',pageSize:String(limit)}).toString();
    const data=await europePmc(signal,()=>json(url,{signal}));
    const items=data?.resultList?.result;
    const total=data?.hitCount;
    if(!Array.isArray(items)||items.length>limit||!Number.isSafeInteger(total)||total<items.length)throw bad();
    const ids=items.map(europePmcId);
    if(new Set(ids).size!==ids.length)throw mismatch();
    return {items,ids,total};
  }

  async function searchProvider(source,query,limit,signal,arxivStart,datacite_resource_type) {
    if(source==='arxiv'){
      const keywords=query.replace(/["\\]/g,' ').trim();
      if(!keywords)throw new ReaderError('invalid_input','Supply keywords for arXiv title search.');
      const page=await queryArxiv({search_query:'ti:"'+keywords+'"',start:String(arxivStart),
        max_results:String(limit),sortBy:'relevance',sortOrder:'descending'},signal);
      if(page.start!==arxivStart||page.records.length>limit)throw bad();
      const omitted_count=Math.min(limit,Math.max(0,page.total-page.start))-page.records.length;
      const next=page.start+page.records.length;
      return {records:page.records.map(arxivRecord),total:page.total,missing_ids:[],omitted_count,
        start:page.start,next_start:!omitted_count&&next<page.total&&next<=maxArxivStart?next:null,
        continuation_limited:next<page.total&&next>maxArxivStart};
    }
    if(source==='europe_pmc'){
      const words=query.match(/[\p{L}\p{N}\p{M}]+/gu);
      if(!words?.length)throw new ReaderError('invalid_input','Supply at least one searchable word.');
      const term='('+words.map(word=>'"'+word+'"').join(' AND ')+')';
      const {items,ids,total}=await searchEuropePmc(term,limit,signal);
      const records=items.flatMap((item,index)=>isBook(item)?[]:[europePmcRecord(item,ids[index])]);
      return {records,total,missing_ids:ids.filter((_,index)=>isBook(items[index])),
        omitted_count:Math.min(limit,total)-items.length};
    }
    if(source==='openalex'){
      if(!/[\p{L}\p{N}]/u.test(query))throw new ReaderError('invalid_input','Supply at least one searchable word.');
      const url=new URL(openAlexUrl);
      url.search=new URLSearchParams({search:query,page:'1',per_page:String(limit),select:openAlexFields}).toString();
      const data=await openAlex(signal,()=>json(url,{signal}));
      const items=data?.results;
      const total=data?.meta?.count;
      if(!Array.isArray(items)||items.length>limit||!Number.isSafeInteger(total)||total<items.length)throw bad();
      const records=items.map(openAlexRecord);
      if(new Set(records.map(item=>item.source_url)).size!==records.length)throw mismatch();
      return {records,total,missing_ids:[],omitted_count:Math.min(limit,total)-records.length,
        provider_timed_out:data.meta.timed_out===true};
    }
    if(source==='datacite'){
      if(!/[\p{L}\p{N}]/u.test(query))throw new ReaderError('invalid_input','Supply at least one searchable word.');
      const url=new URL(dataciteUrl);
      const params={query:'titles.title:'+JSON.stringify(query),
        'page[size]':String(limit),'fields[dois]':dataciteFields};
      if(datacite_resource_type!==undefined)params['resource-type-id']=datacite_resource_type;
      url.search=new URLSearchParams(params).toString();
      const data=await datacite(signal,()=>json(url,{signal}));
      const items=data?.data;
      const total=data?.meta?.total;
      if(!Array.isArray(items)||items.length>limit||!Number.isSafeInteger(total)||total<items.length)throw bad();
      const expectedType=dataciteResourceTypes.get(datacite_resource_type);
      const matchingItems=expectedType?items.filter(item=>item?.attributes?.types?.resourceTypeGeneral===expectedType):items;
      const records=matchingItems.map(dataciteRecord);
      if(new Set(records.map(item=>item.ids.doi)).size!==records.length)throw mismatch();
      return {records,total,missing_ids:[],omitted_count:Math.min(limit,total)-records.length};
    }
    const url=new URL(crossrefUrl);
    url.search=new URLSearchParams({'query.bibliographic':query,rows:String(limit)}).toString();
    const data=await crossref(signal,()=>json(url,{signal}));
    const items=data?.message?.items;
    const total=data?.message?.['total-results'];
    if(data?.status!=='ok'||!Array.isArray(items)||items.length>limit||!Number.isSafeInteger(total)||total<items.length)throw bad();
    const records=items.filter(item=>canonicalDoi(item?.DOI)).map(crossrefRecord);
    return {records,total,missing_ids:[],omitted_count:items.length-records.length+(total>0&&!items.length?total:0)};
  }
  async function searchPapers({query,source='crossref',limit=5,arxiv_start,datacite_resource_type},signal=AbortSignal.timeout(15_000)) {
    if(source!=='arxiv'&&arxiv_start!==undefined)return {status:'error',retrieved_at:now(),
      error:{kind:'invalid_input',message:'Use arxiv_start only with source arxiv.'}};
    if(datacite_resource_type!==undefined&&!dataciteResourceTypes.has(datacite_resource_type))return {status:'error',retrieved_at:now(),
      error:{kind:'invalid_input',message:'Use dataset or software for datacite_resource_type.'}};
    if(source!=='datacite'&&datacite_resource_type!==undefined)return {status:'error',retrieved_at:now(),
      error:{kind:'invalid_input',message:'Use datacite_resource_type only with source datacite.'}};
    const providers=source==='all'?['crossref','europe_pmc']:[source==='pubmed'?'europe_pmc':source];
    const outcomes=await Promise.all(providers.map(async provider=>{
      try{
        const result=await searchProvider(provider,query,limit,signal,arxiv_start??0,datacite_resource_type);
        return {...result,source:provider,status:result.missing_ids.length||result.omitted_count||result.provider_timed_out?'partial':result.records.length?'ok':'empty'};
      }catch(error){return {source:provider,status:'error',records:[],error:failure(error)};}
    }));
    const failed=outcomes.every(outcome=>outcome.status==='error');
    const sources=outcomes.map(({records,...outcome})=>({...outcome,records_returned:records.length}));
    const groups=groupRecords(outcomes.flatMap(outcome=>outcome.records));
    const status=failed?'error':outcomes.some(outcome=>outcome.status==='error'||outcome.status==='partial')||
      groups.some(group=>group.identity_conflict)?'partial':groups.length?'ok':'empty';
    return {status,query,limit,...(source==='pubmed'?{requested_source:source}:{}),coverage:'single_bounded_batch_per_source',retrieved_at:now(),sources,groups,
      ...(failed?{error:sources[0].error}:{})};
  }
  async function crossCheckEditorialStatus(doi,signal,{includeEuropePmcStatus=false}={}) {
    const lookup=async(source,request)=>{
      try{return await request();}
      catch(error){
        const details=failure(error);
        return {source,status:details.kind==='not_found'?'not_found':'error',error:details};
      }
    };
    const outcomes=await Promise.all([
      lookup('crossref',async()=>{
        const url=new URL(crossrefUrl+'/'+encodedDoi(doi));
        const data=await crossref(signal,()=>json(url,{signal}));
        if(data?.status!=='ok')throw bad();
        const result=crossrefRecord(data.message,{includeUpdateSource:true});
        if(result.ids.doi!==doi)throw mismatch();
        return {source:'crossref',status:'ok',ids:{doi:result.ids.doi},source_url:result.source_url,
          metadata_deposited_date:result.metadata_deposited_date,editorial:result.editorial};
      }),
      lookup('openalex',async()=>{
        const url=new URL(openAlexUrl+'/'+encodeURIComponent('doi:'+doi));
        url.searchParams.set('select',openAlexFields+',ids');
        const item=await openAlex(signal,()=>json(url,{signal}));
        if(item?.is_retracted!==undefined&&typeof item.is_retracted!=='boolean')throw bad();
        const result=openAlexRecord(item,{withExternalIds:true});
        if(result.ids.doi!==doi)throw mismatch();
        const hasRetractionFlag=typeof item.is_retracted==='boolean';
        return {source:'openalex',status:'ok',ids:{doi:result.ids.doi},source_url:result.source_url,
          editorial:result.editorial,is_retracted:hasRetractionFlag?item.is_retracted:null,
          retraction_flag_status:hasRetractionFlag?'reported':'missing'};
      }),
      ...(includeEuropePmcStatus?[lookup('europe_pmc',async()=>{
        const {items,ids,total}=await searchEuropePmc('DOI:"'+doi+'"',2,signal);
        if(total===0)throw missing();
        if(total!==1||items.length!==1||ids.length!==1||canonicalDoi(items[0]?.doi)!==doi)throw mismatch();
        if(isBook(items[0]))throw new ReaderError('unsupported_record','This identifier refers to a book record outside the reader scope.');
        const result=europePmcRecord(items[0],ids[0],{withPmcid:true});
        if(result.ids.doi!==doi)throw mismatch();
        return {source:'europe_pmc',status:'ok',ids:{doi:result.ids.doi,pmid:result.ids.pmid},
          source_url:result.source_url,editorial:result.editorial};
      })]:[]),
    ]);
    const successful=outcomes.filter(outcome=>outcome.status==='ok').length;
    const allNotFound=outcomes.every(outcome=>outcome.status==='not_found');
    const status=successful===outcomes.length?'ok':successful?'partial':allNotFound?'not_found':'error';
    const error=successful===0?{
      kind:allNotFound?'not_found':'provider_unavailable',
      message:allNotFound?'No source found this DOI.':'No source returned an exact DOI status record.',
    }:null;
    return {status,requested_doi:doi,retrieved_at:now(),coverage:'one_exact_lookup_per_source',
      requested_sources:outcomes.map(outcome=>outcome.source),sources:outcomes,...(error?{error}:{})};
  }
  async function getPaper({id,source,include_references=false,include_citations=false,include_related_identifiers=false,
    cross_check_status=false,include_europe_pmc_status=false,
    citation_limit=4,citation_page,include_deposited_references=false},deadline) {
    const signal=deadline??AbortSignal.timeout(15_000);
    const input=id.trim();
    const pmid=input.replace(/^pmid:/i,'');
    const pmcid=pmcidPattern.test(input)?input.toUpperCase():null;
    const doi=canonicalDoi(input.replace(/^doi:/i,''));
    const kinds=[...(include_references?['references']:[]),...(include_citations?['citations']:[])];
    try {
      if(typeof include_related_identifiers!=='boolean'){
        throw new ReaderError('invalid_input','Use true or false for include_related_identifiers.');
      }
      if(typeof cross_check_status!=='boolean'){
        throw new ReaderError('invalid_input','Use true or false for cross_check_status.');
      }
      if(typeof include_europe_pmc_status!=='boolean'){
        throw new ReaderError('invalid_input','Use true or false for include_europe_pmc_status.');
      }
      if(include_europe_pmc_status&&!cross_check_status){
        throw new ReaderError('invalid_input','Use include_europe_pmc_status only with cross_check_status.');
      }
      if(cross_check_status){
        if(!doi||doi.includes('"')||(source!==undefined&&source!=='crossref')||kinds.length||
           include_related_identifiers||include_deposited_references||citation_page!==undefined){
          throw new ReaderError('invalid_input','cross_check_status requires one DOI and cannot be combined with a source or relationship lookup.');
        }
        return await crossCheckEditorialStatus(doi,signal,{includeEuropePmcStatus:include_europe_pmc_status});
      }
      if(include_related_identifiers&&source!=='datacite'){
        throw new ReaderError('invalid_input','Use include_related_identifiers only with source datacite.');
      }
      if(typeof include_deposited_references!=='boolean'||
        (include_deposited_references&&(!doi||source!==undefined||kinds.length||include_related_identifiers))){
        throw new ReaderError('invalid_input','Use include_deposited_references with an exact DOI on the default Crossref route.');
      }
      if(citation_page!==undefined&&!kinds.length)
        throw new ReaderError('invalid_input','Use citation_page with include_references or include_citations.');
      const openAlexWork=source==='openalex'?openAlexLookupId.exec(input)?.[1].toUpperCase():null;
      const openAlexCitation=source==='openalex'&&include_citations&&!include_references&&Boolean(openAlexWork);
      if(kinds.length&&!openAlexCitation&&((source&&source!=='europe_pmc')||(!pmidPattern.test(pmid)&&!pmcid))){
        throw new ReaderError('invalid_input',source==='openalex'
          ?'OpenAlex citations require an exact OpenAlex W ID and do not support include_references.'
          :'Europe PMC relationship lookups require a PMID or PMCID.');
      }
      if(source==='openalex'){
        const work=openAlexWork;
        const key=work?'openalex':pmcid?'pmcid':pmidPattern.test(pmid)?'pmid':doi?'doi':null;
        if(!key)throw new ReaderError('invalid_input','Use a DOI, PMID, PMCID or OpenAlex work ID.');
        const value=work??pmcid??(key==='pmid'?pmid:doi);
        const lookup=key==='openalex'?value:key+':'+value;
        const url=new URL(openAlexUrl+'/'+encodeURIComponent(lookup));
        url.searchParams.set('select',openAlexFields+',ids');
        const result=openAlexRecord(await openAlex(signal,()=>json(url,{signal})),{withExternalIds:true});
        if(result.ids[key]!==value)throw mismatch();
        if(include_citations){
          const relation=await readOpenAlexCitations({work,limit:citation_limit,page:citation_page,signal},
            (citationUrl,options)=>openAlex(signal,()=>json(citationUrl,options)));
          return {status:relation.status==='error'||relation.status==='partial'?'partial':'ok',
            record:result,relations:{citations:relation}};
        }
        return {status:'ok',record:result};
      }
      if(source==='datacite'){
        if(!doi)throw new ReaderError('invalid_input','Use a DOI for DataCite lookup.');
        const url=new URL(dataciteUrl+'/'+encodedDoi(doi));
        url.searchParams.set('fields[dois]',include_related_identifiers?dataciteFields+',relatedIdentifiers':dataciteFields);
        const data=await datacite(signal,()=>json(url,{signal}));
        const result=dataciteRecord(data?.data);
        if(result.ids.doi!==doi)throw mismatch();
        if(include_related_identifiers){
          const related=dataciteRelatedIdentifiers(doi,data.data.attributes.relatedIdentifiers);
          const status=['missing','invalid','partial'].includes(related.status)?'partial':'ok';
          return {status,record:result,relations:{related_identifiers:related}};
        }
        return {status:'ok',record:result};
      }
      const medDoi=source==='europe_pmc'&&doi&&!doi.includes('"')?doi:null;
      if(source==='europe_pmc'&&!pmcid&&!pmidPattern.test(pmid)&&!medDoi){
        throw new ReaderError('invalid_input','Use a DOI without quotes, a PMID or a PMCID for Europe PMC.');
      }
      if(pmidPattern.test(pmid)||pmcid||medDoi){
        const term=medDoi?'DOI:"'+medDoi+'"':pmcid?'PMCID:'+pmcid:'EXT_ID:'+pmid;
        const {items,ids,total}=await searchEuropePmc(term,2,signal);
        if(total===0)throw missing();
        if(total!==1||ids.length!==1||(medDoi?canonicalDoi(items[0].doi)!==medDoi:pmcid?items[0].pmcid!==pmcid:ids[0]!==pmid))throw mismatch();
        if(isBook(items[0]))throw new ReaderError('unsupported_record','This identifier refers to a book record outside the reader scope.');
        const result=europePmcRecord(items[0],ids[0],{withPmcid:Boolean(pmcid||source==='europe_pmc')});
        if(!kinds.length)return {status:'ok',record:result};
        const relations={};
        for(const kind of kinds){
          const relationSignal=deadline??AbortSignal.timeout(15_000);
          relations[kind]=await readEuropePmcRelations({source:'MED',id:ids[0],kind,limit:citation_limit,page:citation_page,signal:relationSignal},
            (url,options)=>europePmc(relationSignal,()=>json(url,options)));
        }
        return {status:Object.values(relations).some(relation=>relation.status==='error'||relation.status==='partial')?'partial':'ok',
          record:result,relations};
      }
      const arxivKey=arxivId(input);
      if(arxivKey){
        const page=await queryArxiv({id_list:arxivKey.id,max_results:'1'},signal);
        if(page.start!==0)throw bad();
        if(page.total===0)throw missing();
        if(page.total!==1||page.records.length!==1)throw bad();
        const [item]=page.records;
        if(item.base!==arxivKey.base||(arxivKey.version&&item.version!==arxivKey.version))throw mismatch();
        return {status:'ok',record:arxivRecord(item)};
      }
      if(!doi)throw new ReaderError('invalid_input','Use a DOI, PMID, PMCID or arXiv ID.');
      const url=new URL(crossrefUrl+'/'+encodedDoi(doi));
      const data=await crossref(signal,()=>json(url,{signal}));
      if(data?.status!=='ok')throw bad();
      const result=crossrefRecord(data.message);
      if(result.ids.doi!==doi)throw mismatch();
      if(include_deposited_references){
        const references=crossrefDepositedReferences(data.message,doi,url.href);
        return {status:['ok','empty'].includes(references.status)?'ok':'partial',record:result,
          relations:{deposited_references:references}};
      }
      return {status:'ok',record:result};
    }catch(error){return {status:'error',retrieved_at:now(),error:failure(error)};}
  }
  const readPaper=input=>readLicensedPaper(input,{json,bytes,pace:europePmc});
  return {searchPapers,getPaper,readPaper};
}

export const {searchPapers,getPaper,readPaper}=createPaperClient();
