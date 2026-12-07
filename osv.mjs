import {getJson, pace, ReaderError, safeUrl} from './network.mjs';

const idPattern=/^[a-zA-Z0-9:_.-]+-[a-zA-Z0-9:_.-]+$/;
const millisPattern=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const rangeTypes=new Set(['SEMVER','ECOSYSTEM','GIT']);
const eventTypes=new Set(['introduced','fixed','last_affected','limit']);
const eventValue=/^[a-zA-Z0-9._+~:-]{1,160}$/;
const commitPath=/\/commit\/(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const githubWebPath=/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:(issues|pull)\/[1-9]\d{0,15}|(commit)\/[a-f0-9]{40})$/i;
const schedule=pace(1100);
const invalid=()=>new ReaderError('invalid_input','Supply one exact OSV advisory identifier.');
const malformed=()=>new ReaderError('invalid_upstream_response','OSV returned an unexpected advisory record.');
const validId=value=>typeof value==='string'&&value.length<=120&&idPattern.test(value);
const validDate=value=>typeof value==='string'&&millisPattern.test(value)&&Number.isFinite(Date.parse(value));

function text(value,max) {
  return typeof value==='string'&&value.length<=max&&value.trim()===value&&
    value.length&&!/[\u0000-\u001f\u007f]/.test(value)?value:null;
}

function projectRanges(rows, repositoryOnly) {
  if(rows===undefined)return {ranges:[],invalid:0,truncated:false};
  if(!Array.isArray(rows))return {ranges:[],invalid:1,truncated:false};
  const ranges=[];
  let invalid=0;
  let truncated=rows.length>10;
  for(const row of rows.slice(0,10)){
    if(!rangeTypes.has(row?.type)||(repositoryOnly&&row.type!=='GIT')||
      !Array.isArray(row.events)||!row.events.length){
      invalid++;
      continue;
    }
    const events=[];
    truncated ||= row.events.length>24;
    for(const event of row.events.slice(0,24)){
      const keys=Object.keys(event??{});
      const kind=keys[0];
      if(keys.length!==1||!eventTypes.has(kind)||typeof event[kind]!=='string'||!eventValue.test(event[kind])){
        invalid++;
        continue;
      }
      events.push({[kind]:event[kind]});
    }
    if(!events.length)continue;
    const item={type:row.type,events};
    if(row.type==='GIT'){
      const repo=typeof row.repo==='string'&&!/[?#]/.test(row.repo)?safeUrl(row.repo):null;
      if(!repo){
        invalid++;
        continue;
      }
      item.repository_url=repo;
    }
    ranges.push(item);
  }
  return {ranges,invalid,truncated};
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
    truncated ||= projected.truncated;
    if(repositoryOnly&&!projected.ranges.length){
      if(!projected.invalid)invalidCount++;
      continue;
    }
    affected.push({ecosystem,name,ranges:projected.ranges,
      ...(Array.isArray(row.versions)?{explicit_version_count:row.versions.length}:{})});
  }
  const aliases=[...new Set((Array.isArray(data.aliases)?data.aliases:[]).filter(validId))];
  const fixes=fixCommits(data.references);
  const web=githubWebReferences(data.references);
  truncated ||= aliases.length>10||fixes.length>10||web.length>10;
  return {status:truncated||invalidCount?'partial':'ok',advisory_id:id,retrieved_at:new Date().toISOString(),
    source_url:'https://osv.dev/vulnerability/'+encodeURIComponent(id),api_url:url.href,
    published_at:data.published??null,modified_at:data.modified,withdrawn_at:data.withdrawn??null,
    aliases:aliases.slice(0,10),affected_count:data.affected?.length??null,affected,
    fix_commit_urls:fixes.slice(0,10),github_web_references:web.slice(0,10),truncated,invalid_count:invalidCount};
}
