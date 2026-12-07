import {getJson, pace, ReaderError, safeUrl} from './network.mjs';

const registries = {
  npm:{name:/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i,schedule:pace(1100)},
  pypi:{name:/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i,schedule:pace(1100)},
  'crates.io':{name:/^[a-z0-9][a-z0-9_-]{0,63}$/i,schedule:pace(1100)},
};
const userAgent = 'ResearchHubMCP-Packages/1.0 (https://github.com/ke-1t/research-hub-mcp)';
const exactVersion = /^[0-9][0-9a-z.!+_-]{0,127}$/i;
const invalid = () => new ReaderError('invalid_input','Supply a supported registry, package name, and exact version.');
const malformed = () => new ReaderError('invalid_upstream_response','The registry returned unexpected package metadata.');
const mismatch = () => new ReaderError('identity_mismatch','The registry returned a different package or version.');
const pythonName = name => name.toLowerCase().replace(/[-_.]+/g,'-');

function bounded(value) {
  if(typeof value!=='string'||/[\u0000-\u001f\u007f]/.test(value))return null;
  const text=value.trim();
  return text&&text.length<=120?text:null;
}

function repositoryLink(value) {
  if(typeof value!=='string'||/[\s?#]/.test(value))return null;
  const url=safeUrl(value.replace(/^git\+/i,''));
  if(!url)return null;
  const parsed=new URL(url);
  const parts=parsed.pathname.replace(/\/$/,'').replace(/\.git$/,'').split('/').slice(1);
  const allowed=parsed.hostname==='gitlab.com'?parts.length>=2&&parts.length<=8:
    ['github.com','codeberg.org'].includes(parsed.hostname)&&parts.length===2;
  if(!allowed||parts.some(part=>!/^[a-z0-9_][a-z0-9_.-]*$/i.test(part)))return null;
  return parsed.origin+'/'+parts.join('/');
}

function pythonRepository(projectUrls) {
  if(!projectUrls||typeof projectUrls!=='object'||Array.isArray(projectUrls))return null;
  const labels=new Set(['source','source code','repository','code','github']);
  for(const [label,value] of Object.entries(projectUrls)){
    if(!labels.has(label.toLowerCase()))continue;
    const url=repositoryLink(value);
    if(url)return url;
  }
  return null;
}

function timestamp(value) {
  return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+]00:00)$/.test(value)&&
    Number.isFinite(Date.parse(value))?value:null;
}

function firstUpload(files) {
  if(!Array.isArray(files))return null;
  let first=null;
  for(const file of files){
    const time=timestamp(file?.upload_time_iso_8601);
    if(time&&(!first||Date.parse(time)<Date.parse(first)))first=time;
  }
  return first;
}

function requestUrl(ecosystem,name,version) {
  const release=encodeURIComponent(version);
  if(ecosystem==='npm')return new URL('https://registry.npmjs.org/'+encodeURIComponent(name)+'/'+release);
  if(ecosystem==='pypi')return new URL('https://pypi.org/pypi/'+pythonName(name)+'/'+release+'/json');
  return new URL('https://crates.io/api/v1/crates/'+name+'/'+release);
}

function releaseMetadata(ecosystem,data) {
  const item=ecosystem==='pypi'?data?.info:ecosystem==='crates.io'?data?.version:data;
  if(!item||typeof item!=='object'||Array.isArray(item))throw malformed();
  if(ecosystem==='npm'){
    const repository=typeof item.repository==='object'?item.repository?.url:item.repository;
    return {name:item.name,version:item.version,license:item.license,repository:repositoryLink(repository),
      runtime:'node',requirement:item.engines?.node,deprecated:typeof item.deprecated==='string'&&!!item.deprecated.trim()};
  }
  if(ecosystem==='pypi'){
    return {name:item.name,version:item.version,license:bounded(item.license_expression)??item.license,
      repository:pythonRepository(item.project_urls),runtime:'python',requirement:item.requires_python,
      yanked:item.yanked,firstUpload:firstUpload(data.urls)};
  }
  return {name:item.crate,version:item.num,license:item.license,repository:repositoryLink(item.repository),
    runtime:'rust',requirement:item.rust_version,yanked:item.yanked,published:timestamp(item.created_at)};
}

function sourceUrl(ecosystem,name,version) {
  const release=encodeURIComponent(version);
  if(ecosystem==='npm')return 'https://www.npmjs.com/package/'+name+'/v/'+release;
  if(ecosystem==='pypi')return 'https://pypi.org/project/'+pythonName(name)+'/'+release+'/';
  return 'https://crates.io/crates/'+name+'/'+release;
}

export async function getPackageMetadata({ecosystem,name,version,include_npm_publication_time=false}={},json=getJson) {
  if(typeof ecosystem!=='string'||!Object.hasOwn(registries,ecosystem)||typeof name!=='string'||
    name.length>214||!registries[ecosystem].name.test(name)||typeof version!=='string'||!exactVersion.test(version)||
    typeof include_npm_publication_time!=='boolean'||(include_npm_publication_time&&ecosystem!=='npm'))throw invalid();
  const url=requestUrl(ecosystem,name,version);
  const signal=AbortSignal.timeout(15_000);
  const read=target=>{
    const request=()=>json(target,{signal,userAgent,decompress:true});
    return json===getJson?registries[ecosystem].schedule(signal,request):request();
  };
  const data=await read(url);
  const result=releaseMetadata(ecosystem,data);
  if(typeof result.name!=='string'||result.name.length>214||!registries[ecosystem].name.test(result.name)||
    typeof result.version!=='string'||!exactVersion.test(result.version))throw malformed();
  const sameName=ecosystem==='pypi'?pythonName(result.name)===pythonName(name):result.name===name;
  if(!sameName||result.version!==version)throw mismatch();
  let publishedAt=result.published??null;
  let publication;
  if(include_npm_publication_time){
    const metadataUrl=new URL('https://registry.npmjs.org/'+encodeURIComponent(result.name));
    try {
      const metadata=await read(metadataUrl);
      if(typeof metadata?.name!=='string')throw malformed();
      if(metadata.name!==result.name)throw mismatch();
      if(metadata.time!==undefined&&(!metadata.time||typeof metadata.time!=='object'||Array.isArray(metadata.time)))throw malformed();
      if(metadata.time&&Object.hasOwn(metadata.time,result.version))publishedAt=timestamp(metadata.time[result.version]);
      publication={status:publishedAt?'ok':'missing',source_url:metadataUrl.href};
    } catch(error) {
      if(!(error instanceof ReaderError))throw error;
      publication={status:'error',source_url:metadataUrl.href,error:{kind:error.kind,
        ...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}};
    }
  }
  const requirement=bounded(result.requirement);
  const fields={
    declared_license:bounded(result.license),
    declared_repository_url:result.repository,
    runtime_requirement:requirement?{runtime:result.runtime,requirement}:null,
    published_at:publishedAt,
    first_artifact_uploaded_at:result.firstUpload??null,
    deprecated:result.deprecated??null,
    yanked:typeof result.yanked==='boolean'?result.yanked:null,
  };
  return {status:publication&&publication.status!=='ok'?'partial':'ok',ecosystem,name:result.name,version:result.version,
    source_url:sourceUrl(ecosystem,result.name,result.version),registry_url:url.href,
    retrieved_at:new Date().toISOString(),...fields,...(publication?{publication}:{}),
    missing_fields:Object.keys(fields).filter(field=>fields[field]===null)};
}
