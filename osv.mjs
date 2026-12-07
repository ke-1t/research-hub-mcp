import {createHash} from 'node:crypto';
import {getJson, osvQueryUrl, pace, queryOsvVersion, ReaderError, safeUrl} from './network.mjs';
import {validatePackageCoordinates} from './packages.mjs';

const idPattern=/^[a-zA-Z0-9:_.-]+-[a-zA-Z0-9:_.-]+$/;
const millisPattern=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const pageTokenPattern=/^[A-Za-z0-9+/_=-]{1,4020}$/;
const rangeTypes=new Set(['SEMVER','ECOSYSTEM','GIT']);
const eventTypes=new Set(['introduced','fixed','last_affected','limit']);
const eventValue=/^[a-zA-Z0-9._+~:-]{1,160}$/;
const commitPath=/\/commit\/(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const githubWebPath=/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:(issues|pull)\/[1-9]\d{0,15}|(commit)\/[a-f0-9]{40})$/i;
const schedule=pace(1100);
const invalid=()=>new ReaderError('invalid_input','Supply one exact OSV advisory identifier.');
const malformed=()=>new ReaderError('invalid_upstream_response','OSV returned an unexpected advisory record.');
const invalidPageToken=()=>new ReaderError('invalid_cursor','Pass the next_page_token returned for the same package and version.');
const validId=value=>typeof value==='string'&&value.length<=120&&idPattern.test(value);
const validDate=value=>typeof value==='string'&&millisPattern.test(value)&&Number.isFinite(Date.parse(value));

function packageBinding({ecosystem,name,version}) {
  return createHash('sha256').update(JSON.stringify([ecosystem,name,version])).digest('hex');
}

function decodePageToken(value,coordinates) {
  if(typeof value!=='string'||value.length>4096)return null;
  const match=/^osv1\.([a-f0-9]{64})\.([A-Za-z0-9+/_=-]{1,4020})$/.exec(value);
  if(!match||match[1]!==packageBinding(coordinates))return null;
  return match[2];
}

function encodePageToken(value,coordinates) {
  if(typeof value!=='string'||!pageTokenPattern.test(value))throw malformed();
  const token=`osv1.${packageBinding(coordinates)}.${value}`;
  if(token.length>4096)throw malformed();
  return token;
}

function queryPage(data,pageToken) {
  if(!data||typeof data!=='object'||Array.isArray(data)||
    Object.keys(data).some(key=>!['vulns','next_page_token'].includes(key))||
    (Object.hasOwn(data,'vulns')&&!Array.isArray(data.vulns))||(data.vulns?.length??0)>4096){
    throw new ReaderError('invalid_upstream_response','OSV returned an unexpected query page.');
  }
  const next=data.next_page_token;
  if(next!==undefined&&next!==null&&(typeof next!=='string'||!pageTokenPattern.test(next)||next===pageToken)){
    throw new ReaderError('invalid_upstream_response','OSV returned an invalid page token.');
  }
  const advisories=[];
  const seen=new Set();
  let invalidCount=0,duplicateCount=0;
  for(const item of data.vulns??[]){
    if(!item||typeof item!=='object'||Array.isArray(item)||!validId(item.id)||!validDate(item.modified)){
      invalidCount++;
      continue;
    }
    if(seen.has(item.id)){
      duplicateCount++;
      continue;
    }
    seen.add(item.id);
    advisories.push({advisory_id:item.id,modified_at:item.modified,
      origin_url:'https://osv.dev/vulnerability/'+encodeURIComponent(item.id)});
  }
  return {advisories,invalidCount,duplicateCount,nextPageToken:next??null,pageSize:data.vulns?.length??0};
}

export async function searchPackageAdvisories(input={},query=queryOsvVersion) {
  const coordinates=validatePackageCoordinates(input);
  const hasPageToken=Object.hasOwn(input,'page_token');
  const pageToken=hasPageToken?decodePageToken(input.page_token,coordinates):undefined;
  if(hasPageToken&&pageToken===null)throw invalidPageToken();
  const signal=AbortSignal.timeout(25_000);
  const request=()=>query({...coordinates,...(pageToken===undefined?{}:{page_token:pageToken})},{signal});
  const data=query===queryOsvVersion?await schedule(signal,request):await request();
  if(!Array.isArray(data?.results)||data.results.length!==1){
    throw new ReaderError('invalid_upstream_response','OSV did not return a single query result.');
  }
  const page=queryPage(data.results[0],pageToken);
  const nextPageToken=page.nextPageToken===null?null:encodePageToken(page.nextPageToken,coordinates);
  const hasMore=nextPageToken!==null;
  const truncated=hasMore||page.invalidCount>0||page.duplicateCount>0;
  return {status:truncated?'partial':page.advisories.length?'ok':'empty',provider:'OSV.dev',
    ecosystem:coordinates.ecosystem,name:coordinates.name,version:coordinates.version,
    source_url:osvQueryUrl,retrieved_at:new Date().toISOString(),coverage:'one_osv_query_page',
    returned_count:page.advisories.length,page_size:page.pageSize,omitted_count:page.invalidCount+page.duplicateCount,
    invalid_count:page.invalidCount,duplicate_count:page.duplicateCount,truncated,has_more:hasMore,
    next_page_token:nextPageToken,safety_verdict:'not_provided',advisories:page.advisories};
}

function text(value,max) {
  return typeof value==='string'&&value.length<=max&&value.trim()===value&&
    value.length&&!/[\u0000-\u001f\u007f]/.test(value)?value:null;
}

function eventKind(event) {
  const keys=Object.keys(event??{});
  const kind=keys[0];
  if(keys.length!==1||!eventTypes.has(kind)||typeof event[kind]!=='string')return null;
  return (kind==='limit'&&event[kind]==='*')||eventValue.test(event[kind])?kind:null;
}

function projectRanges(rows, repositoryOnly) {
  if(rows===undefined)return {ranges:[],invalid:0,truncated:false,schemaIssues:[]};
  if(!Array.isArray(rows))return {ranges:[],invalid:1,truncated:false,schemaIssues:[]};
  const ranges=[];
  const schemaIssues=[];
  let invalid=0;
  let truncated=rows.length>10;
  for(const row of rows.slice(0,10)){
    if(!rangeTypes.has(row?.type)||(repositoryOnly&&row.type!=='GIT')||
      !Array.isArray(row.events)||!row.events.length){
      invalid++;
      continue;
    }
    const events=[];
    const sourceKinds=row.events.map(eventKind).filter(Boolean);
    truncated ||= row.events.length>24;
    for(const event of row.events.slice(0,24)){
      const kind=eventKind(event);
      if(!kind){
        invalid++;
        continue;
      }
      events.push({[kind]:event[kind]});
    }
    if(!events.length)continue;
    const codes=[];
    if(!sourceKinds.includes('introduced'))codes.push('missing_introduced');
    if(sourceKinds.includes('fixed')&&sourceKinds.includes('last_affected'))codes.push('mixed_fixed_and_last_affected');
    const item={type:row.type,events};
    if(row.type==='GIT'){
      const repo=typeof row.repo==='string'&&!/[?#]/.test(row.repo)?safeUrl(row.repo):null;
      if(!repo){
        invalid++;
        continue;
      }
      item.repository_url=repo;
    }
    const returnedRangeIndex=ranges.length;
    ranges.push(item);
    if(codes.length)schemaIssues.push({range_index:returnedRangeIndex,codes});
  }
  return {ranges,invalid,truncated,schemaIssues};
}

function projectAliases(value,present) {
  if(!present)return {aliases:[],inputCount:null,invalid:0,duplicates:0,omitted:0,truncated:false};
  if(!Array.isArray(value))return {aliases:[],inputCount:null,invalid:1,duplicates:0,omitted:1,truncated:false};
  const all=[];
  const seen=new Set();
  let invalid=0,duplicates=0;
  for(const alias of value){
    if(!validId(alias)){
      invalid++;
      continue;
    }
    if(seen.has(alias)){
      duplicates++;
      continue;
    }
    seen.add(alias);
    all.push(alias);
  }
  const truncated=all.length>10;
  const omitted=invalid+duplicates+Math.max(0,all.length-10);
  return {aliases:all.slice(0,10),inputCount:value.length,invalid,duplicates,omitted,truncated};
}

function fixCommits(references) {
  const urls=[];
  for(const ref of Array.isArray(references)?references:[]){
    if(ref?.type!=='FIX'||typeof ref.url!=='string'||/[?#]/.test(ref.url))continue;
    const href=safeUrl(ref.url);
    if(!href)continue;
    const url=new URL(href);
    if(['github.com','gitlab.com','codeberg.org'].includes(url.hostname)&&commitPath.test(url.pathname)&&!urls.includes(href)){
      urls.push(href);
      if(urls.length>10)break;
    }
  }
  return urls;
}

function githubWebReferences(references) {
  const records=new Map();
  for(const ref of Array.isArray(references)?references:[]){
    if(ref?.type!=='WEB'||typeof ref.url!=='string'||/[?#]/.test(ref.url))continue;
    const href=safeUrl(ref.url);
    if(!href)continue;
    const url=new URL(href);
    const match=githubWebPath.exec(url.pathname);
    if(url.hostname!=='github.com'||!match)continue;
    const kind=match[2]?'commit':match[1].toLowerCase()==='pull'?'pull_request':'issue';
    records.set(href,{type:'WEB',kind,url:href});
    if(records.size>10)break;
  }
  return [...records.values()];
}

export async function readSoftwareAdvisory({id}={},json=getJson) {
  if(!validId(id))throw invalid();
  const url=new URL('https://api.osv.dev/v1/vulns/'+encodeURIComponent(id));
  const signal=AbortSignal.timeout(15_000);
  const request=()=>json(url,{signal,decompress:true});
  const data=await (json===getJson?schedule(signal,request):request());
  if(!data||!validId(data.id)||!validDate(data.modified)||
    [data.published,data.withdrawn].some(date=>date!=null&&!validDate(date))||
    (data.affected!==undefined&&!Array.isArray(data.affected)))throw malformed();
  if(data.id!==id)throw new ReaderError('identity_mismatch','OSV returned a different advisory identifier.');
  const affected=[];
  let invalidCount=0;
  let rangeSchemaIssueCount=0;
  let truncated=(data.affected?.length??0)>10;
  for(const row of (data.affected??[]).slice(0,10)){
    const ecosystem=text(row?.package?.ecosystem,60);
    const name=text(row?.package?.name,214);
    const repositoryOnly=row?.package===undefined;
    if(!repositoryOnly&&(!ecosystem||!name)){
      invalidCount++;
      continue;
    }
    const projected=projectRanges(row?.ranges,repositoryOnly);
    invalidCount+=projected.invalid;
    rangeSchemaIssueCount+=projected.schemaIssues.reduce((count,issue)=>count+issue.codes.length,0);
    truncated ||= projected.truncated;
    if(repositoryOnly&&!projected.ranges.length){
      if(!projected.invalid)invalidCount++;
      continue;
    }
    affected.push({ecosystem,name,ranges:projected.ranges,
      ...(projected.schemaIssues.length?{range_schema_issues:projected.schemaIssues}:{}),
      ...(Array.isArray(row.versions)?{explicit_version_count:row.versions.length}:{})});
  }
  const aliasProjection=projectAliases(data.aliases,Object.hasOwn(data,'aliases'));
  const aliases=aliasProjection.aliases;
  const fixes=fixCommits(data.references);
  const web=githubWebReferences(data.references);
  truncated ||= aliasProjection.truncated||fixes.length>10||web.length>10;
  const aliasOmissions=aliasProjection.omitted>0;
  return {status:truncated||invalidCount||rangeSchemaIssueCount||aliasOmissions?'partial':'ok',advisory_id:id,retrieved_at:new Date().toISOString(),
    source_url:'https://osv.dev/vulnerability/'+encodeURIComponent(id),api_url:url.href,
    published_at:data.published??null,modified_at:data.modified,withdrawn_at:data.withdrawn??null,
    withdrawal_state:data.withdrawn?'withdrawn':'not_marked_withdrawn',
    aliases,alias_input_count:aliasProjection.inputCount,alias_invalid_count:aliasProjection.invalid,
    alias_duplicate_count:aliasProjection.duplicates,alias_omitted_count:aliasProjection.omitted,
    affected_count:data.affected?.length??null,affected,range_schema_issue_count:rangeSchemaIssueCount,
    fix_commit_urls:fixes.slice(0,10),github_web_references:web.slice(0,10),truncated,invalid_count:invalidCount};
}
