import {createHash} from 'node:crypto';
import {getBytes, getJson, pace, ReaderError, safeUrl} from './network.mjs';

const registries = {
  npm:{name:/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i,schedule:pace(1100)},
  pypi:{name:/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i,schedule:pace(1100)},
  'crates.io':{name:/^[a-z0-9][a-z0-9_-]{0,63}$/i,schedule:pace(1100)},
};
const userAgent = 'ResearchHubMCP-Packages/1.0 (https://github.com/ke-1t/research-hub-mcp)';
const exactVersion = /^[0-9][0-9a-z.!+_-]{0,127}$/i;
const maxArtifacts = 20;
const invalid = () => new ReaderError('invalid_input','Supply a supported registry, package name, and exact version.');
const malformed = () => new ReaderError('invalid_upstream_response','The registry returned unexpected package metadata.');
const mismatch = () => new ReaderError('identity_mismatch','The registry returned a different package or version.');
const pythonName = name => name.toLowerCase().replace(/[-_.]+/g,'-');

export function validatePackageCoordinates(input={}) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw invalid();
  const {ecosystem,name,version}=input;
  if(typeof ecosystem!=='string'||!Object.hasOwn(registries,ecosystem)||typeof name!=='string'||
    name.length>214||!registries[ecosystem].name.test(name)||typeof version!=='string'||!exactVersion.test(version))throw invalid();
  return {ecosystem,name,version};
}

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

function fileName(value) {
  return typeof value==='string'&&value.length<=255&&!/[\/\\\u0000-\u001f\u007f]/.test(value)&&value.trim()===value?value:null;
}

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value)&&value>=0?value:null;
}

function hexDigest(value,bytes) {
  return typeof value==='string'&&value.length===bytes*2&&/^[a-f0-9]+$/i.test(value)?value.toLowerCase():null;
}

function npmIntegrity(value,maxTokens=8) {
  if(typeof value!=='string'||value.length>2048)return [];
  const byteLengths={sha1:20,sha256:32,sha384:48,sha512:64};
  const found=[];
  for(const token of value.trim().split(/\s+/).slice(0,maxTokens)){
    const match=/^(sha1|sha256|sha384|sha512)-([a-z0-9+/]+={0,2})$/i.exec(token);
    if(!match)continue;
    const algorithm=match[1].toLowerCase(),encoded=match[2],bytes=byteLengths[algorithm];
    try{
      const decoded=Buffer.from(encoded,'base64');
      if(decoded.length!==bytes||decoded.toString('base64')!==encoded)continue;
      found.push({algorithm,encoding:'base64',value:encoded,registry_field:'dist.integrity'});
    }catch{}
  }
  return found;
}

function officialUrl(value,hostname) {
  const safe=safeUrl(value);
  if(!safe)return null;
  try{
    const parsed=new URL(safe);
    if(parsed.origin!=='https://'+hostname||parsed.search||parsed.hash)return null;
    return parsed;
  }catch{return null;}
}

function npmArchiveUrl(value,name,version) {
  const parsed=officialUrl(value,'registry.npmjs.org');
  if(!parsed)return null;
  let segments;
  try{segments=parsed.pathname.split('/').map(segment=>decodeURIComponent(segment));}catch{return null;}
  const nameSegments=name.split('/');
  const unscopedName=nameSegments.at(-1);
  const expected=['',...nameSegments,'-',unscopedName+'-'+version+'.tgz'];
  if(segments.length!==expected.length||segments.some((segment,index)=>segment!==expected[index]))return null;
  const filename=fileName(unscopedName+'-'+version+'.tgz');
  return filename?{url:parsed.href,filename}:null;
}

function pypiArchiveUrl(value,filename) {
  const parsed=officialUrl(value,'files.pythonhosted.org');
  if(!parsed||!parsed.pathname.startsWith('/packages/')||!filename)return null;
  let basename;
  try{basename=decodeURIComponent(parsed.pathname.split('/').at(-1));}catch{return null;}
  return basename===filename?parsed.href:null;
}

function declaredPypiDigests(digests) {
  if(!digests||typeof digests!=='object'||Array.isArray(digests))return [];
  const specs={md5:16,sha1:20,sha256:32,sha384:48,sha512:64,blake2b_256:32};
  const result=[];
  for(const [algorithm,bytes] of Object.entries(specs)){
    const value=hexDigest(digests[algorithm],bytes);
    if(value)result.push({algorithm,encoding:'hex',value,registry_field:'urls[].digests.'+algorithm});
  }
  return result;
}

function pypiArtifact(entry) {
  const filename=fileName(entry?.filename);
  return {filename,artifact_type:bounded(entry?.packagetype),
    archive_url:pypiArchiveUrl(entry?.url,filename),uploaded_at:timestamp(entry?.upload_time_iso_8601),
    archive_size_bytes:nonnegativeInteger(entry?.size),unpacked_size_bytes:null,file_count:null,
    declared_digests:declaredPypiDigests(entry?.digests)};
}

function npmAttestationReference(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const parsed=officialUrl(value.url,'registry.npmjs.org');
  if(!parsed||!parsed.pathname.startsWith('/-/npm/v1/attestations/'))return null;
  const provenance=value.provenance;
  const predicateType=provenance&&typeof provenance==='object'&&!Array.isArray(provenance)?
    bounded(provenance.predicateType):null;
  if(!predicateType)return null;
  return {status:'not_fetched',url:parsed.href,predicate_type:predicateType};
}

function artifactMetadata(ecosystem,data,registryUrl,publishedAt) {
  const item=ecosystem==='pypi'?data?.info:ecosystem==='crates.io'?data?.version:data;
  const artifacts=[];
  let artifactCount=null,truncated=false;
  let attestationReference=null;
  if(ecosystem==='npm'){
    const dist=item?.dist;
    artifactCount=dist&&typeof dist==='object'&&!Array.isArray(dist)?1:0;
    if(artifactCount){
      const digests=npmIntegrity(dist.integrity);
      const shasum=hexDigest(dist.shasum,20);
      if(shasum)digests.push({algorithm:'sha1',encoding:'hex',value:shasum,registry_field:'dist.shasum'});
      const archive=npmArchiveUrl(dist.tarball,item.name,item.version);
      artifacts.push({filename:archive?.filename??null,artifact_type:'tarball',archive_url:archive?.url??null,uploaded_at:publishedAt,
        archive_size_bytes:null,unpacked_size_bytes:nonnegativeInteger(dist.unpackedSize),file_count:nonnegativeInteger(dist.fileCount),
        declared_digests:digests.slice(0,8)});
      attestationReference=npmAttestationReference(dist.attestations);
    }
  }else if(ecosystem==='pypi'){
    const files=Array.isArray(data?.urls)?data.urls:null;
    artifactCount=files?.length??null;
    if(files){
      truncated=files.length>maxArtifacts;
      artifacts.push(...files.slice(0,maxArtifacts).map(pypiArtifact));
    }
  }else{
    artifactCount=1;
    const checksum=hexDigest(item?.checksum,32);
    const filename=fileName(item?.crate+'-'+item?.num+'.crate');
    artifacts.push({filename,artifact_type:'crate',
      archive_url:'https://crates.io/api/v1/crates/'+encodeURIComponent(item.crate)+'/'+encodeURIComponent(item.num)+'/download',
      uploaded_at:timestamp(item?.created_at),archive_size_bytes:nonnegativeInteger(item?.crate_size),
      unpacked_size_bytes:null,file_count:null,
      declared_digests:checksum?[{algorithm:'sha256',encoding:'hex',value:checksum,registry_field:'version.checksum'}]:[]});
  }
  const omitted=artifactCount===null?0:Math.max(0,artifactCount-artifacts.length);
  const hasArtifactDeclaration=artifactCount===null?artifacts.length>0:artifactCount>0;
  const allComplete=artifacts.length>0&&artifacts.every(artifact=>artifact.declared_digests.length>0&&artifact.archive_url!==null);
  const status=!hasArtifactDeclaration?'unavailable':allComplete&&!truncated&&omitted===0?'ok':'partial';
  const gitHead=ecosystem==='npm'&&typeof item?.gitHead==='string'&&/^[a-f0-9]{40}$/i.test(item.gitHead)?
    {value:item.gitHead.toLowerCase(),source:'npm_registry_gitHead',verification:'unverified'}:null;
  return {status,registry_url:registryUrl,record_binding:'exact_package_version',digest_provenance:'registry_declared',
    source_repository_binding:'not_verified',archive_bytes_fetched:false,artifact_count:artifactCount,
    returned_count:artifacts.length,omitted_count:omitted,truncated,artifacts,
    ...(ecosystem==='npm'?{attestation_reference:attestationReference,declared_git_head:gitHead}:{})};
}

async function verifyArtifact({filename,artifacts,data,ecosystem,name,version,signal},bytes) {
  const provenance={filename,scope:'registry_archive_bytes'};
  const unavailable=reason=>({...provenance,retrieved_at:new Date().toISOString(),
    status:'unavailable',reason,archive_bytes_fetched:false});
  const candidates=ecosystem==='pypi'&&Array.isArray(data.urls)?
    data.urls.filter(file=>file?.filename===filename).map(pypiArtifact):
    artifacts.filter(artifact=>artifact.filename===filename);
  if(candidates.length!==1)return unavailable(candidates.length?'ambiguous_file':'file_not_listed');
  const [artifact]=candidates;
  if(!artifact.archive_url)return unavailable('official_url_unavailable');
  const digests=ecosystem==='npm'?npmIntegrity(data.dist?.integrity,Infinity):artifact.declared_digests;
  const algorithm=['sha512','sha384','sha256'].find(a=>digests.some(digest=>digest.algorithm===a));
  if(!algorithm)return unavailable('strong_digest_unavailable');
  const expected=digests.find(digest=>digest.algorithm===algorithm);
  if(digests.some(digest=>digest.algorithm===algorithm&&digest.value!==expected.value)){
    return unavailable('conflicting_declared_digests');
  }
  const endpoint=ecosystem==='crates.io'?
    'https://static.crates.io/crates/'+encodeURIComponent(name)+'/'+encodeURIComponent(name+'-'+version+'.crate'):
    artifact.archive_url;
  const source={...provenance,source_url:endpoint,expected_digest:expected};
  try {
    const request=()=>bytes(new URL(endpoint),{signal,userAgent,accept:'application/octet-stream'});
    const response=await (bytes===getBytes?registries[ecosystem].schedule(signal,request):request());
    if(response.status!==200||!Buffer.isBuffer(response.body)){
      throw new ReaderError('invalid_upstream_response','The official archive endpoint returned an unexpected response.');
    }
    const observed=createHash(algorithm).update(response.body).digest(expected.encoding);
    const sizeMatches=artifact.archive_size_bytes===null?null:artifact.archive_size_bytes===response.body.length;
    return {...source,retrieved_at:new Date().toISOString(),
      status:observed===expected.value&&sizeMatches!==false?'match':'mismatch',
      observed_digest:{algorithm,encoding:expected.encoding,value:observed},
      byte_count:response.body.length,declared_size_matches:sizeMatches,archive_bytes_fetched:true};
  } catch(error){
    if(!(error instanceof ReaderError))throw error;
    return {...source,retrieved_at:new Date().toISOString(),status:'error',archive_bytes_fetched:false,
      error:{kind:error.kind,...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}};
  }
}

export async function getPackageMetadata(input={},json=getJson,bytes=getBytes) {
  const {ecosystem,name,version}=validatePackageCoordinates(input);
  const {include_npm_publication_time=false,include_artifact_metadata=false,verify_artifact_filename}=input;
  if(typeof include_npm_publication_time!=='boolean'||(include_npm_publication_time&&ecosystem!=='npm')||
    typeof include_artifact_metadata!=='boolean'||(verify_artifact_filename!==undefined&&
    (!fileName(verify_artifact_filename)||verify_artifact_filename==='.'||verify_artifact_filename==='..')))throw invalid();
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
  const artifacts=(include_artifact_metadata||verify_artifact_filename!==undefined)?artifactMetadata(ecosystem,data,url.href,publishedAt):null;
  const verification=verify_artifact_filename===undefined?null:await verifyArtifact({
    filename:verify_artifact_filename,artifacts:artifacts.artifacts,data,ecosystem,name:result.name,version:result.version,signal,
  },bytes);
  if(verification?.archive_bytes_fetched)artifacts.archive_bytes_fetched=true;
  const partial=(publication&&publication.status!=='ok')||(artifacts&&artifacts.status!=='ok')||
    (verification&&verification.status!=='match');
  return {status:partial?'partial':'ok',ecosystem,name:result.name,version:result.version,
    source_url:sourceUrl(ecosystem,result.name,result.version),registry_url:url.href,
    retrieved_at:new Date().toISOString(),...fields,...(publication?{publication}:{}),
    ...(artifacts?{artifact_metadata:artifacts}:{}),...(verification?{artifact_verification:verification}:{}),
    missing_fields:Object.keys(fields).filter(field=>fields[field]===null)};
}
