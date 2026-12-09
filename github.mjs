import { getJson, pace, ReaderError } from './network.mjs';

const api='https://api.github.com';
const maxPage=100;
const maxSearchResults=1000;
const timelinePageSize=20;
const repositoryPattern=/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9_.-]{1,100})$/;
const searchPace=pace(6100,{waitAfterRequest:true,honorRateLimits:false});
const corePace=pace(1100,{honorRateLimits:false});
const providerPace=pace(0);
const malformed=()=>new ReaderError('invalid_upstream_response','GitHub returned an unexpected issue record.');
const identityMismatch=()=>new ReaderError('identity_mismatch','GitHub returned an issue from a different repository or number.');
const mergeShaPattern=/^[a-f0-9]{40}$/;
const mergeEventPageSize=20;
const gitShaPattern=/^[a-f0-9]{40}$/i;
const gitObjectTypes=new Set(['commit','tag','tree','blob']);
const maxAnnotatedTagDepth=8;

function repositoryIdentity(value) {
  if(typeof value!=='string')throw new ReaderError('invalid_input','Use one public GitHub repository in owner/repo form.');
  const match=repositoryPattern.exec(value.trim());
  if(!match||match[2]==='.'||match[2]==='..')throw new ReaderError('invalid_input','Use one public GitHub repository in owner/repo form.');
  return {repository:`${match[1]}/${match[2]}`,apiUrl:`${api}/repos/${match[1]}/${match[2]}`};
}

function cleanText(value,max) {
  if(typeof value!=='string'||!value.trim())return null;
  return value.replace(/\s+/g,' ').trim().slice(0,max).toWellFormed();
}

function sourceDate(value,nullable=false) {
  if(nullable&&value===null)return null;
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))throw malformed();
  return value;
}

function issueRecord(item,{repository,apiUrl},expectedNumber) {
  if(!item||typeof item!=='object'||Array.isArray(item))throw malformed();
  const number=item.number;
  if(!Number.isSafeInteger(number)||number<1||
    (expectedNumber!==undefined&&number!==expectedNumber))throw identityMismatch();
  if(typeof item.repository_url!=='string'||item.repository_url.toLowerCase()!==apiUrl.toLowerCase())throw identityMismatch();
  const kind=item.pull_request?'pull_request':'issue';
  const expectedHtml=`https://github.com/${repository}/${kind==='pull_request'?'pull':'issues'}/${number}`;
  const expectedApi=`${apiUrl}/issues/${number}`;
  if(typeof item.html_url!=='string'||item.html_url.toLowerCase()!==expectedHtml.toLowerCase()||
    typeof item.url!=='string'||item.url.toLowerCase()!==expectedApi.toLowerCase())throw identityMismatch();
  if(!Number.isSafeInteger(item.id)||item.id<1||typeof item.node_id!=='string'||!item.node_id||
    !['open','closed'].includes(item.state)||!Array.isArray(item.labels)||
    !Number.isSafeInteger(item.comments)||item.comments<0)throw malformed();
  const title=cleanText(item.title,500);
  if(!title)throw malformed();
  const labels=item.labels.slice(0,20).map(label=>cleanText(typeof label==='string'?label:label?.name,100));
  if(labels.some(label=>!label))throw malformed();
  return {
    issue_id:item.id,node_id:item.node_id,repository,number,kind,title,
    title_truncated:item.title.trim().length>500,
    state:item.state,state_reason:cleanText(item.state_reason,40),
    created_at:sourceDate(item.created_at),updated_at:sourceDate(item.updated_at),closed_at:sourceDate(item.closed_at,true),
    comments_count:item.comments,labels,labels_truncated:item.labels.length>20,
    source_url:item.html_url,
  };
}

async function publicRepository(identity,signal,fetchJson) {
  const data=await requestJson(new URL(identity.apiUrl),signal,fetchJson);
  if(!data||!Number.isSafeInteger(data.id)||data.id<1||typeof data.full_name!=='string'||
    typeof data.private!=='boolean'||typeof data.url!=='string'||typeof data.html_url!=='string')
    throw malformed();
  if(data.full_name.toLowerCase()!==identity.repository.toLowerCase())throw identityMismatch();
  if(data.private||data.visibility&&data.visibility!=='public')
    throw new ReaderError('upstream_denied','The requested repository is not public.');
  if(data.url.toLowerCase()!==identity.apiUrl.toLowerCase()||
    data.html_url.toLowerCase()!==`https://github.com/${data.full_name}`.toLowerCase())throw identityMismatch();
  identity.repository=data.full_name;
  identity.apiUrl=data.url;
  identity.repositoryId=data.id;
  identity.repositoryIsFork=typeof data.fork==='boolean'?data.fork:undefined;
  identity.repositoryParent=data.fork===true&&typeof data.parent?.full_name==='string'?data.parent.full_name:null;
}

async function requestJson(url,signal,fetchJson,{search=false,withLink=false}={}) {
  const request=()=>fetchJson(url,{signal,decompress:true,...(withLink?{withLink}: {})});
  return fetchJson===getJson?(search?searchPace:corePace)(signal,()=>providerPace(signal,request)):request();
}

export async function searchGithubIssues({repository,query,state='open',kind='all',limit=5,page=1},fetchJson=getJson) {
  const identity=repositoryIdentity(repository);
  if(query!==undefined&&(typeof query!=='string'||!query.trim()||query.length>200||/[\u0000-\u001f\u007f:]/.test(query)))
    throw new ReaderError('invalid_input','Use plain search terms without GitHub qualifiers.');
  if(!['open','closed','all'].includes(state)||!['issue','pull_request','all'].includes(kind)||
    !Number.isInteger(limit)||limit<1||limit>10||!Number.isInteger(page)||page<1||page>maxPage)
    throw new ReaderError('invalid_input','GitHub search arguments are outside the supported bounds.');
  const terms=[`repo:${identity.repository}`,'in:title'];
  if(state!=='all')terms.push(`is:${state}`);
  if(kind!=='all')terms.push(kind==='pull_request'?'is:pr':'is:issue');
  if(query)terms.push(query.trim());
  const url=new URL('/search/issues',api);
  url.searchParams.set('q',terms.join(' '));
  url.searchParams.set('sort','updated');
  url.searchParams.set('order','desc');
  url.searchParams.set('per_page',String(limit));
  url.searchParams.set('page',String(page));
  const signal=AbortSignal.timeout(15_000);
  const started=performance.now();
  await publicRepository(identity,signal,fetchJson);
  const data=await requestJson(url,signal,fetchJson,{search:true});
  if(!data||!Number.isSafeInteger(data.total_count)||data.total_count<0||
    typeof data.incomplete_results!=='boolean'||!Array.isArray(data.items)||data.items.length>limit||data.total_count<data.items.length)throw malformed();
  const items=[];
  let identityMismatchCount=0;
  for(const item of data.items){
    try{items.push(issueRecord(item,identity));}
    catch(error){
      if(error instanceof ReaderError&&error.kind==='identity_mismatch'){identityMismatchCount++;continue;}
      throw error;
    }
  }
  const windowTotal=Math.min(data.total_count,maxSearchResults);
  const moreWithinWindow=page*limit<windowTotal;
  const pagingLimited=moreWithinWindow&&page===maxPage;
  const nextPage=moreWithinWindow&&!pagingLimited?page+1:null;
  const searchWindowCapped=data.total_count>maxSearchResults;
  const partialReasons=[
    ...(nextPage!==null?['next_page_available']:[]),
    ...(pagingLimited?['page_limit_reached']:[]),
    ...(data.incomplete_results?['provider_incomplete_results']:[]),
    ...(searchWindowCapped?['search_window_limit']:[]),
    ...(identityMismatchCount?['identity_mismatch']:[]),
  ];
  const status=partialReasons.length?'partial':items.length?'ok':'empty';
  return {
    source:'github',status,repository:identity.repository,repository_id:identity.repositoryId,query:query?.trim()??null,state,kind,
    total_count:data.total_count,page,limit,returned_count:items.length,
    has_more:moreWithinWindow,next_page:nextPage,paging_limited:pagingLimited,incomplete_results:data.incomplete_results,
    search_window_capped:searchWindowCapped,omitted_identity_mismatch_count:identityMismatchCount,
    ...(partialReasons.length?{partial_reasons:partialReasons}:{}),items,
    retrieved_at:new Date().toISOString(),duration_ms:+(performance.now()-started).toFixed(1),
  };
}

async function issueReferences(issueUrl,identity,number,page,signal,fetchJson) {
  const url=new URL(issueUrl.href+'/timeline');
  url.searchParams.set('per_page',String(timelinePageSize));
  url.searchParams.set('page',String(page));
  try {
    const {data,link}=await requestJson(url,signal,fetchJson,{withLink:true});
    if(!Array.isArray(data)||data.length>timelinePageSize||data.some(event=>typeof event?.event!=='string'))
      throw malformed();
    const items=[];
    let omitted=0;
    for(const event of data){
      if(event.event!=='cross-referenced')continue;
      try {
        if(event.source?.type!=='issue'||event.source.issue?.repository?.private===true)throw malformed();
        const linked=issueRecord(event.source.issue,identity);
        if(linked.number===number)continue;
        items.push({relation:'referenced_by',number:linked.number,kind:linked.kind,
          source_url:linked.source_url,recorded_at:sourceDate(event.created_at)});
      } catch(error) {
        if(!(error instanceof ReaderError))throw error;
        omitted++;
      }
    }
    // Treat Link only as a continuation signal. Build every request from the verified issue URL.
    const hasMore=typeof link==='string'&&/(?:^|,)\s*<[^>]+>\s*;\s*rel="next"/.test(link);
    return {status:omitted||hasMore?'partial':items.length?'ok':'empty',
      page,next_page:hasMore&&page<maxPage?page+1:null,has_more:hasMore,
      events_scanned:data.length,omitted_count:omitted,items};
  } catch(error) {
    if(!(error instanceof ReaderError))throw error;
    return {status:'error',page,error:{kind:error.kind,
      ...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}};
  }
}

async function pullMerge(identity,record,signal,fetchJson) {
  if(record.kind!=='pull_request')return {status:'not_applicable'};
  const url=new URL(`${identity.apiUrl}/pulls/${record.number}`);
  try {
    const data=await requestJson(url,signal,fetchJson);
    if(!data||typeof data.merged!=='boolean'||typeof data.base?.repo?.full_name!=='string'||
      typeof data.html_url!=='string')throw malformed();
    if(data.number!==record.number||data.base.repo.private!==false||
      data.base.repo.full_name.toLowerCase()!==identity.repository.toLowerCase()||
      data.html_url.toLowerCase()!==record.source_url.toLowerCase())throw identityMismatch();
    if(!data.merged)return {status:'unmerged',source_url:record.source_url};
    const at=sourceDate(data.merged_at);
    const details={status:'merged',merged_at:at,source_url:record.source_url};
    const eventsUrl=new URL(`${identity.apiUrl}/issues/${record.number}/events`);
    eventsUrl.searchParams.set('per_page',String(mergeEventPageSize));
    try {
      // The current REST version reports the commit through the merge event.
      const events=await requestJson(eventsUrl,signal,fetchJson);
      if(!Array.isArray(events)||events.length>mergeEventPageSize)throw malformed();
      const hashes=new Set();
      for(const event of events){
        if(event?.event!=='merged'||Date.parse(event.created_at)!==Date.parse(at))continue;
        const sha=event.commit_id;
        if(typeof sha!=='string'||!mergeShaPattern.test(sha)||typeof event.commit_url!=='string'||
          event.commit_url.toLowerCase()!==`${identity.apiUrl}/commits/${sha}`.toLowerCase())throw malformed();
        hashes.add(sha);
      }
      if(hashes.size>1)throw identityMismatch();
      if(!hashes.size)return {...details,commit_status:'unavailable'};
      const [sha]=hashes;
      return {...details,commit_status:'verified',merge_commit_sha:sha,
        commit_url:`https://github.com/${identity.repository}/commit/${sha}`};
    } catch(error) {
      if(!(error instanceof ReaderError))throw error;
      return {...details,commit_status:'unavailable',commit_error:{kind:error.kind,
        ...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}};
    }
  } catch(error) {
    if(!(error instanceof ReaderError))throw error;
    return {status:'error',error:{kind:error.kind,
      ...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}};
  }
}

export async function getGithubIssueMetadata({repository,issue_number,reference_page,include_merge_details},fetchJson=getJson) {
  const identity=repositoryIdentity(repository);
  if(!Number.isSafeInteger(issue_number)||issue_number<1||issue_number>2147483647)
    throw new ReaderError('invalid_input','Use a positive GitHub issue or pull request number.');
  if(reference_page!==undefined&&(!Number.isInteger(reference_page)||reference_page<1||reference_page>maxPage))
    throw new ReaderError('invalid_input','Use a GitHub timeline page between 1 and 100.');
  if(include_merge_details!==undefined&&typeof include_merge_details!=='boolean')
    throw new ReaderError('invalid_input','Choose whether to include GitHub pull request merge details.');
  const url=new URL(`${identity.apiUrl}/issues/${issue_number}`);
  const signal=AbortSignal.timeout(15_000);
  const started=performance.now();
  const item=await requestJson(url,signal,fetchJson);
  const record=issueRecord(item,identity,issue_number);
  const references=reference_page===undefined?undefined:
    await issueReferences(url,identity,issue_number,reference_page,signal,fetchJson);
  const merge=include_merge_details?await pullMerge(identity,record,signal,fetchJson):undefined;
  const status=references?.status==='partial'||references?.status==='error'||merge?.status==='error'||
    merge?.commit_status==='unavailable'?'partial':'ok';
  return {source:'github',status,...record,...(references?{references}:{}),...(merge?{merge}:{}),
    retrieved_at:new Date().toISOString(),duration_ms:+(performance.now()-started).toFixed(1)};
}

function exactTagName(value) {
  const invalidCharacter=/[\u0000-\u0020\u007f~^:?*\[\]\\]/;
  if(typeof value!=='string'||!value||value.length>255||value!==value.trim()||
    value.startsWith('refs/')||value==='@'||value.startsWith('/')||value.endsWith('/')||value.endsWith('.')||
    value.includes('..')||value.includes('//')||value.includes('@{')||invalidCharacter.test(value)||
    value.split('/').some(part=>!part||part.startsWith('.')||part.endsWith('.lock')))
    throw new ReaderError('invalid_input','Use one exact Git tag name without a refs/tags/ prefix.');
  return value;
}

function encodedPath(value) {
  return value.split('/').map(encodeURIComponent).join('/');
}

function gitObjectUrl(identity,type,sha) {
  const plural={commit:'commits',tag:'tags',tree:'trees',blob:'blobs'}[type];
  return `${identity.apiUrl}/git/${plural}/${sha}`;
}

function readTagReference(data,identity,tag) {
  const name=`refs/tags/${tag}`;
  const expectedUrl=`${identity.apiUrl}/git/refs/tags/${encodedPath(tag)}`;
  if(!data||typeof data!=='object'||Array.isArray(data)||data.ref!==name||
    typeof data.url!=='string'||data.url.toLowerCase()!==expectedUrl.toLowerCase())
    throw new ReaderError('identity_mismatch','GitHub returned a different tag reference.');
  const object=data.object;
  if(!object||typeof object!=='object'||!gitObjectTypes.has(object.type)||
    typeof object.sha!=='string'||!gitShaPattern.test(object.sha)||typeof object.url!=='string')
    throw new ReaderError('invalid_upstream_response','GitHub returned an unexpected tag reference.');
  const sha=object.sha.toLowerCase();
  if(object.url.toLowerCase()!==gitObjectUrl(identity,object.type,sha).toLowerCase())
    throw new ReaderError('identity_mismatch','GitHub returned a tag object from a different repository.');
  return {ref:name,url:expectedUrl,object:{type:object.type,sha}};
}

async function resolveTagTarget(reference,identity,signal,fetchJson) {
  let target=reference.object;
  const seen=new Set();
  const tagObjects=[];
  while(target.type==='tag'){
    if(tagObjects.length>=maxAnnotatedTagDepth||seen.has(target.sha))
      throw new ReaderError('invalid_upstream_response','GitHub returned a cyclic or excessively nested annotated tag.');
    seen.add(target.sha);
    const url=new URL(gitObjectUrl(identity,'tag',target.sha));
    const data=await requestJson(url,signal,fetchJson);
    if(!data||typeof data!=='object'||Array.isArray(data)||typeof data.sha!=='string'||
      data.sha.toLowerCase()!==target.sha||typeof data.tag!=='string'||!data.tag.trim()||
      typeof data.url!=='string'||data.url.toLowerCase()!==url.href.toLowerCase())
      throw new ReaderError('identity_mismatch','GitHub returned a different annotated tag object.');
    const object=data.object;
    if(!object||typeof object!=='object'||!gitObjectTypes.has(object.type)||
      typeof object.sha!=='string'||!gitShaPattern.test(object.sha)||typeof object.url!=='string')
      throw new ReaderError('invalid_upstream_response','GitHub returned an unexpected annotated tag target.');
    const objectSha=object.sha.toLowerCase();
    if(object.url.toLowerCase()!==gitObjectUrl(identity,object.type,objectSha).toLowerCase())
      throw new ReaderError('identity_mismatch','The annotated tag points to an object from a different repository.');
    tagObjects.push({name:data.tag,sha:target.sha,object_type:object.type,object_sha:objectSha});
    target={type:object.type,sha:objectSha};
  }
  return {target,tagObjects};
}

function compareLineage(data,identity,commitSha,tagCommitSha,url) {
  const statusValues=new Set(['ahead','behind','identical','diverged']);
  if(!data||typeof data!=='object'||Array.isArray(data)||!statusValues.has(data.status)||
    !Number.isSafeInteger(data.ahead_by)||data.ahead_by<0||!Number.isSafeInteger(data.behind_by)||data.behind_by<0||
    !gitShaPattern.test(data.base_commit?.sha??'')||!gitShaPattern.test(data.merge_base_commit?.sha??'')||
    (data.head_commit!==undefined&&data.head_commit!==null&&(!gitShaPattern.test(data.head_commit?.sha??'')||
      data.head_commit.sha.toLowerCase()!==tagCommitSha)))
    throw new ReaderError('invalid_upstream_response','GitHub returned an unexpected commit comparison.');
  const base=data.base_commit.sha.toLowerCase();
  const head=tagCommitSha;
  const mergeBase=data.merge_base_commit.sha.toLowerCase();
  if(base!==commitSha||head!==tagCommitSha)
    throw new ReaderError('identity_mismatch','GitHub compared different base or head commits.');
  let permalinkUrl;
  if(data.permalink_url!==undefined){
    let permalink;
    try{permalink=new URL(data.permalink_url);}catch{throw new ReaderError('invalid_upstream_response','GitHub returned an invalid comparison permalink.');}
    const pathPrefix=`/${identity.repository}/compare/`;
    const refs=/^([^/:]+):([a-f0-9]{7,40})\.\.\.([^/:]+):([a-f0-9]{7,40})$/i.exec(permalink.pathname.slice(pathPrefix.length));
    if(permalink.protocol!=='https:'||permalink.hostname!=='github.com'||permalink.username||permalink.password||
      permalink.port||permalink.search||permalink.hash||!permalink.pathname.toLowerCase().startsWith(pathPrefix.toLowerCase())||
      !refs||!commitSha.startsWith(refs[2].toLowerCase())||!tagCommitSha.startsWith(refs[4].toLowerCase()))
      throw new ReaderError('identity_mismatch','GitHub returned a permalink for different comparison commits or repository.');
    permalinkUrl=permalink.href;
  }
  if((data.status==='identical'&&(base!==head||data.ahead_by!==0||data.behind_by!==0||mergeBase!==base))||
    (data.status==='ahead'&&(data.ahead_by<1||data.behind_by!==0||mergeBase!==base))||
    (data.status==='behind'&&(data.ahead_by!==0||data.behind_by<1||mergeBase!==head))||
    (data.status==='diverged'&&(data.ahead_by<1||data.behind_by<1||mergeBase===base||mergeBase===head)))
    throw new ReaderError('invalid_upstream_response','GitHub returned inconsistent commit ancestry metadata.');
  const relation=data.status==='identical'?'same_commit':data.status==='ahead'?'ancestor':'not_ancestor';
  return {status:relation,comparison_status:data.status,
    ...(data.status==='behind'?{reason:'tag_is_ancestor'}:data.status==='diverged'?{reason:'diverged'}:{}),
    base_commit_sha:base,tag_commit_sha:head,merge_base_sha:mergeBase,
    ahead_by:data.ahead_by,behind_by:data.behind_by,source_url:url.href,
    ...(permalinkUrl?{permalink_url:permalinkUrl}:{})};
}

function lineageError(error) {
  return {kind:error.kind,...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})};
}

async function publishedTagRelease(identity,tag,signal,fetchJson) {
  const encoded=encodeURIComponent(tag);
  const url=new URL(`${identity.apiUrl}/releases/tags/${encoded}`);
  try {
    const data=await requestJson(url,signal,fetchJson);
    if(!Number.isSafeInteger(data?.id)||data.id<1||typeof data.prerelease!=='boolean'||
      typeof data.draft!=='boolean')throw malformed();
    const webPrefix=`https://github.com/${identity.repository}/releases/tag/`;
    if(data.tag_name!==tag||data.url!==`${identity.apiUrl}/releases/${data.id}`||
      ![webPrefix+encoded,webPrefix+encodedPath(tag)].includes(data.html_url))throw identityMismatch();
    if(data.draft)throw new ReaderError('upstream_denied','GitHub did not return a published release.');
    return {status:'published',release_id:data.id,tag,published_at:sourceDate(data.published_at),
      prerelease:data.prerelease,source_url:data.html_url,api_url:url.href};
  } catch(error) {
    if(!(error instanceof ReaderError))throw error;
    if(error.kind==='not_found')return {status:'not_found',api_url:url.href};
    return {status:'unavailable',api_url:url.href,error:lineageError(error)};
  }
}

export async function getGithubTagCommitLineage({repository,tag,commit_sha,include_release_metadata=false},fetchJson=getJson) {
  const identity=repositoryIdentity(repository);
  const exactTag=exactTagName(tag);
  if(typeof commit_sha!=='string'||!gitShaPattern.test(commit_sha))
    throw new ReaderError('invalid_input','Use a full 40-character Git commit SHA.');
  if(typeof include_release_metadata!=='boolean')
    throw new ReaderError('invalid_input','Choose whether to include published GitHub release metadata.');
  const commitSha=commit_sha.toLowerCase();
  const started=performance.now();
  const signal=AbortSignal.timeout(15_000);
  await publicRepository(identity,signal,fetchJson);
  const refUrl=new URL(`${identity.apiUrl}/git/ref/tags/${encodedPath(exactTag)}`);
  const base={source:'github',repository:identity.repository,repository_id:identity.repositoryId,
    tag:exactTag,commit_sha:commitSha,source_url:refUrl.href,
    repository_is_fork:typeof identity.repositoryIsFork==='boolean'?identity.repositoryIsFork:null,
    repository_parent:identity.repositoryParent??null};
  const finish=async result=>{
    const release=include_release_metadata?await publishedTagRelease(identity,exactTag,signal,fetchJson):undefined;
    const releaseUnavailable=release?.status==='unavailable'&&['ok','partial'].includes(result.status);
    return {...base,...result,...(release?{release}:{}),
      ...(releaseUnavailable?{status:'partial',partial_reasons:[...(result.partial_reasons??[]),'release_unavailable']}:{}),
      retrieved_at:new Date().toISOString(),duration_ms:+(performance.now()-started).toFixed(1)};
  };
  let reference;
  try {
    reference=readTagReference(await requestJson(refUrl,signal,fetchJson),identity,exactTag);
  } catch(error) {
    if(!(error instanceof ReaderError))throw error;
    const status=error.kind==='not_found'?'not_found':'error';
    const details=lineageError(error);
    return finish({status,tag_status:status,tag_ref_stability:'not_checked',tag_ref_url:refUrl.href,
      error:{...details,message:error.message},ancestry:{status:'unavailable',error:details}});
  }
  let resolved;
  try {
    resolved=await resolveTagTarget(reference,identity,signal,fetchJson);
  } catch(error) {
    if(!(error instanceof ReaderError))throw error;
    return finish({status:'partial',tag_status:'unavailable',tag_ref:reference,
      tag_objects:[],tag_commit_sha:null,tag_ref_stability:'unverified',tag_ref_url:refUrl.href,
      ancestry:{status:'unavailable',error:lineageError(error)},partial_reasons:['tag_object_unavailable']});
  }
  const tagCommitSha=resolved.target.type==='commit'?resolved.target.sha:null;
  const tagRef={name:reference.ref,object_type:reference.object.type,object_sha:reference.object.sha,
    source_url:`https://github.com/${identity.repository}/tree/${encodedPath(exactTag)}`};
  let ancestry;
  const partialReasons=[];
  if(!tagCommitSha){
    ancestry={status:'unavailable',reason:'tag_target_not_commit',target_type:resolved.target.type};
    partialReasons.push('tag_target_not_commit');
  } else {
    const compareUrl=new URL(`${identity.apiUrl}/compare/${commitSha}...${tagCommitSha}`);
    compareUrl.searchParams.set('per_page','1');
    compareUrl.searchParams.set('page','2');
    try {
      ancestry=compareLineage(await requestJson(compareUrl,signal,fetchJson),identity,commitSha,tagCommitSha,compareUrl);
    } catch(error) {
      if(!(error instanceof ReaderError))throw error;
      ancestry={status:'unavailable',error:lineageError(error),source_url:compareUrl.href};
      partialReasons.push('comparison_unavailable');
    }
  }
  let stability='stable';
  try {
    const current=readTagReference(await requestJson(refUrl,signal,fetchJson),identity,exactTag);
    if(current.object.type!==reference.object.type||current.object.sha!==reference.object.sha){
      stability='moved';
      partialReasons.push('tag_moved');
    }
  } catch(error) {
    if(!(error instanceof ReaderError))throw error;
    stability='unverified';
    partialReasons.push('tag_ref_recheck_unavailable');
  }
  return finish({status:partialReasons.length?'partial':'ok',tag_status:'resolved',tag_ref:tagRef,
    tag_objects:resolved.tagObjects,tag_commit_sha:tagCommitSha,tag_ref_stability:stability,
    tag_ref_url:refUrl.href,ancestry,...(partialReasons.length?{partial_reasons:partialReasons}:{})});
}


const githubLoginPattern=/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const githubActivityLimitMax=5;
const githubActivityPageMax=60;
const githubPullRequestEventTypes=new Set([
  'PullRequestEvent','PullRequestReviewEvent','PullRequestReviewCommentEvent','PullRequestReviewThreadEvent',
]);
const githubIssueEventTypes=new Set(['IssuesEvent','IssueCommentEvent']);
const githubLinkedEventTypes=new Set([...githubIssueEventTypes,...githubPullRequestEventTypes]);
const githubActivityMalformed=()=>new ReaderError('invalid_upstream_response','GitHub returned an unexpected public activity record.');
const githubActivityIdentityMismatch=()=>new ReaderError('identity_mismatch','GitHub returned activity for a different public identity.');
const githubUrlEquals=(actual,expected)=>typeof actual==='string'&&actual.toLowerCase()===expected.toLowerCase();

function githubNextPage(link) {
  return typeof link==='string'&&/(?:^|,)\s*<[^>]+>\s*;\s*rel="?next"?/.test(link);
}

function activityPageResult(items,{page,limit,link,omitted={},maxPage=githubActivityPageMax}={}) {
  const hasMore=githubNextPage(link);
  const pagingLimited=hasMore&&page===maxPage;
  const nextPage=hasMore&&!pagingLimited?page+1:null;
  const partialReasons=[
    ...(nextPage!==null?['next_page_available']:[]),
    ...(pagingLimited?['page_limit_reached']:[]),
    ...(omitted.identity_mismatch?['identity_mismatch']:[]),
    ...(omitted.invalid?['invalid_records']:[]),
    ...(omitted.visibility?['visibility_filtered']:[]),
    ...(omitted.verification?['verification_incomplete']:[]),
  ];
  return {
    status:partialReasons.length?'partial':items.length?'ok':'empty',
    page,limit,returned_count:items.length,has_more:hasMore,next_page:nextPage,paging_limited:pagingLimited,
    ...(Object.keys(omitted).some(key=>omitted[key]>0)?{omitted:Object.fromEntries(Object.entries(omitted).filter(([,count])=>count>0))}:{}),...(partialReasons.length?{partial_reasons:partialReasons}:{}),items,
  };
}

function githubActivityUserRecord(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||
     !Number.isSafeInteger(value.id)||value.id<1||typeof value.login!=='string'||
     !githubLoginPattern.test(value.login)||!['User','Organization'].includes(value.type)||
     !githubUrlEquals(value.url,api+'/users/'+value.login)||
     !githubUrlEquals(value.html_url,'https://github.com/'+value.login))
    throw githubActivityMalformed();
  return {id:value.id,login:value.login,type:value.type,source_url:value.html_url};
}

function eventRepository(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||!Number.isSafeInteger(value.id)||value.id<1)
    throw githubActivityMalformed();
  const identity=repositoryIdentity(value.name);
  if(!githubUrlEquals(value.url,identity.apiUrl))throw githubActivityIdentityMismatch();
  return {id:value.id,identity};
}

function releaseHtmlMatches(value,identity,tag) {
  if(typeof value!=='string')return false;
  try {
    const url=new URL(value);
    const prefix='/'+identity.repository+'/releases/tag/';
    if(url.origin!=='https://github.com'||url.username||url.password||url.port||url.search||url.hash||
       !url.pathname.toLowerCase().startsWith(prefix.toLowerCase()))return false;
    return decodeURIComponent(url.pathname.slice(prefix.length))===tag;
  } catch { return false; }
}

function eventReference(event,repository) {
  const payload=event.payload;
  if(!payload||typeof payload!=='object'||Array.isArray(payload))throw githubActivityMalformed();
  if(githubLinkedEventTypes.has(event.type)) {
    const pullEvent=githubPullRequestEventTypes.has(event.type);
    const value=pullEvent?payload.pull_request:payload.issue;
    const number=value?.number;
    if(!value||!Number.isSafeInteger(value.id)||value.id<1||!Number.isSafeInteger(number)||number<1||
       number>2147483647)throw githubActivityMalformed();
    const isPullRequest=pullEvent||Boolean(value.pull_request);
    const issueApi=repository.identity.apiUrl+'/issues/'+number;
    const pullApi=repository.identity.apiUrl+'/pulls/'+number;
    const sourceUrl='https://github.com/'+repository.identity.repository+'/'+(isPullRequest?'pull':'issues')+'/'+number;
    if(isPullRequest) {
      const checkEventHtmlUrl=!pullEvent||value.html_url!==undefined;
      if((checkEventHtmlUrl&&!githubUrlEquals(value.html_url,sourceUrl))||
         !githubUrlEquals(value.url,pullEvent?pullApi:issueApi)||
         (value.issue_url!==undefined&&!githubUrlEquals(value.issue_url,issueApi))||
         (value.pull_request?.url!==undefined&&!githubUrlEquals(value.pull_request.url,pullApi))||
         (value.repository_url!==undefined&&!githubUrlEquals(value.repository_url,repository.identity.apiUrl)))
        throw githubActivityIdentityMismatch();
    } else if(!githubUrlEquals(value.url,issueApi)||
        !githubUrlEquals(value.html_url,sourceUrl)||
        !githubUrlEquals(value.repository_url,repository.identity.apiUrl)) {
      throw githubActivityIdentityMismatch();
    }
    return {kind:isPullRequest?'pull_request':'issue',id:value.id,number,source_url:sourceUrl,
      ...(isPullRequest?{id_kind:pullEvent?'pull_request':'issue'}:{}),
    };
  }
  if(event.type==='ReleaseEvent') {
    const release=payload.release;
    if(!release||!Number.isSafeInteger(release.id)||release.id<1||
       typeof release.tag_name!=='string'||!release.tag_name||release.tag_name.length>255||
       !githubUrlEquals(release.url,repository.identity.apiUrl+'/releases/'+release.id)||
       !releaseHtmlMatches(release.html_url,repository.identity,release.tag_name)||
       release.draft===true)
      throw githubActivityIdentityMismatch();
    return {kind:'release',id:release.id,tag:release.tag_name,source_url:release.html_url};
  }
  return null;
}

function eventCandidate(value,profile) {
  if(!value||typeof value!=='object'||Array.isArray(value))throw githubActivityMalformed();
  if(value.public!==true)throw new ReaderError('event_not_public','GitHub did not mark this event public.');
  if(!value.actor||value.actor.id!==profile.id||typeof value.actor.login!=='string'||
     value.actor.login.toLowerCase()!==profile.login.toLowerCase())throw githubActivityIdentityMismatch();
  if(typeof value.id!=='string'&&!Number.isSafeInteger(value.id))throw githubActivityMalformed();
  const id=String(value.id);
  if(!/^[1-9]\d{0,39}$/.test(id)||typeof value.type!=='string'||!value.type||
     typeof value.created_at!=='string'||!Number.isFinite(Date.parse(value.created_at)))throw githubActivityMalformed();
  const repository=eventRepository(value.repo);
  if(value.payload?.repository_id!==undefined&&value.payload.repository_id!==repository.id)
    throw githubActivityIdentityMismatch();
  const reference=eventReference(value,repository);
  return {id,type:value.type,action:cleanText(value.payload?.action,80),occurred_at:value.created_at,
    repository,reference};
}

async function verifyActivityRepository(id,signal,fetchJson) {
  const data=await requestJson(new URL(api+'/repositories/'+id),signal,fetchJson);
  if(!data||!Number.isSafeInteger(data.id)||typeof data.full_name!=='string'||
     typeof data.private!=='boolean'||typeof data.url!=='string'||typeof data.html_url!=='string')
    throw githubActivityMalformed();
  if(data.id!==id)throw githubActivityIdentityMismatch();
  let identity;
  try { identity=repositoryIdentity(data.full_name); }
  catch { throw githubActivityMalformed(); }
  if(!githubUrlEquals(data.url,identity.apiUrl)||
     !githubUrlEquals(data.html_url,'https://github.com/'+identity.repository))
    throw githubActivityIdentityMismatch();
  if(data.private||data.visibility&&data.visibility!=='public')
    throw new ReaderError('upstream_denied','The event repository is not public.');
  return {id,identity};
}

async function verifyActivityReference(reference,repository,signal,fetchJson) {
  if(reference.kind==='release') {
    const url=new URL(repository.identity.apiUrl+'/releases/'+reference.id);
    const release=await requestJson(url,signal,fetchJson);
    if(!release||release.id!==reference.id||release.tag_name!==reference.tag||
       !githubUrlEquals(release.url,url.href)||
       !releaseHtmlMatches(release.html_url,repository.identity,reference.tag)||release.draft===true)
      throw githubActivityIdentityMismatch();
    return;
  }
  if(reference.id_kind==='pull_request') {
    const url=new URL(repository.identity.apiUrl+'/pulls/'+reference.number);
    const pull=await requestJson(url,signal,fetchJson);
    if(!pull||pull.id!==reference.id||pull.number!==reference.number||
       !githubUrlEquals(pull.url,url.href)||!githubUrlEquals(pull.html_url,reference.source_url)||
       !githubUrlEquals(pull.issue_url,repository.identity.apiUrl+'/issues/'+reference.number))
      throw githubActivityIdentityMismatch();
    return;
  }
  const url=new URL(repository.identity.apiUrl+'/issues/'+reference.number);
  const record=issueRecord(await requestJson(url,signal,fetchJson),repository.identity,reference.number);
  if(record.issue_id!==reference.id||record.kind!==reference.kind||
     !githubUrlEquals(record.source_url,reference.source_url))
    throw githubActivityIdentityMismatch();
}

function activityFailure(error,page,limit) {
  return {status:'error',page,limit,returned_count:0,has_more:null,next_page:null,paging_limited:false,items:[],
    error:{kind:error.kind,...(error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}};
}

async function githubPeoplePage(username,relation,{page,limit,signal,fetchJson}) {
  const url=new URL(api+'/users/'+encodeURIComponent(username)+'/'+relation);
  url.searchParams.set('per_page',String(limit));
  url.searchParams.set('page',String(page));
  let response;
  try { response=await requestJson(url,signal,fetchJson,{withLink:true}); }
  catch(error) {
    if(!(error instanceof ReaderError))throw error;
    return activityFailure(error,page,limit);
  }
  const data=response?.data;
  if(!Array.isArray(data)||data.length>limit)return activityFailure(githubActivityMalformed(),page,limit);
  const items=[],omitted={identity_mismatch:0,invalid:0};
  for(const value of data) {
    try { items.push(githubActivityUserRecord(value)); }
    catch(error) {
      if(!(error instanceof ReaderError))throw error;
      if(error.kind==='identity_mismatch')omitted.identity_mismatch++;
      else omitted.invalid++;
    }
  }
  return activityPageResult(items,{page,limit,link:response.link,omitted});
}

async function githubEventsPage(username,profile,{page,limit,signal,fetchJson}) {
  const url=new URL(api+'/users/'+encodeURIComponent(username)+'/events/public');
  url.searchParams.set('per_page',String(limit));
  url.searchParams.set('page',String(page));
  let response;
  try { response=await requestJson(url,signal,fetchJson,{withLink:true}); }
  catch(error) {
    if(!(error instanceof ReaderError))throw error;
    return activityFailure(error,page,limit);
  }
  const data=response?.data;
  if(!Array.isArray(data)||data.length>limit)return activityFailure(githubActivityMalformed(),page,limit);
  const omitted={identity_mismatch:0,invalid:0,visibility:0,verification:0};
  const candidates=[];
  const seen=new Set();
  for(const value of data) {
    try {
      const candidate=eventCandidate(value,profile);
      if(seen.has(candidate.id))throw githubActivityIdentityMismatch();
      seen.add(candidate.id);
      candidates.push(candidate);
    } catch(error) {
      if(!(error instanceof ReaderError))throw error;
      if(error.kind==='event_not_public')omitted.visibility++;
      else if(error.kind==='identity_mismatch')omitted.identity_mismatch++;
      else omitted.invalid++;
    }
  }
  const repositories=new Map();
  for(const candidate of candidates) {
    const id=candidate.repository.id;
    if(repositories.has(id))continue;
    try {
      repositories.set(id,{repository:await verifyActivityRepository(id,signal,fetchJson)});
    } catch(error) {
      if(!(error instanceof ReaderError))throw error;
      repositories.set(id,{error});
    }
  }
  const checkedReferences=new Map();
  const items=[];
  for(const candidate of candidates) {
    const repositoryCheck=repositories.get(candidate.repository.id);
    if(repositoryCheck?.error) {
      if(repositoryCheck.error.kind==='identity_mismatch')omitted.identity_mismatch++;
      else omitted.verification++;
      continue;
    }
    const repository=repositoryCheck.repository;
    if(!githubUrlEquals(candidate.repository.identity.repository,repository.identity.repository)||
       !githubUrlEquals(candidate.repository.identity.apiUrl,repository.identity.apiUrl)) {
      omitted.identity_mismatch++;
      continue;
    }
    if(candidate.reference) {
      const reference=candidate.reference;
      const key=[reference.kind,reference.id_kind,repository.id,reference.id,reference.number??reference.tag??''].join(':');
      if(!checkedReferences.has(key)) {
        try {
          await verifyActivityReference(reference,repository,signal,fetchJson);
          checkedReferences.set(key,{ok:true});
        } catch(error) {
          if(!(error instanceof ReaderError))throw error;
          checkedReferences.set(key,{error});
        }
      }
      const referenceCheck=checkedReferences.get(key);
      if(referenceCheck.error) {
        if(referenceCheck.error.kind==='identity_mismatch')omitted.identity_mismatch++;
        else omitted.verification++;
        continue;
      }
    }
    items.push({id:candidate.id,type:candidate.type,action:candidate.action,occurred_at:candidate.occurred_at,
      repository:{id:repository.id,name:repository.identity.repository,
        source_url:'https://github.com/'+repository.identity.repository},
      ...(candidate.reference?{reference:candidate.reference}:{}),
    });
  }
  return activityPageResult(items,{page,limit,link:response.link,omitted});
}

export async function readGithubUserActivity({username,limit=5,page=1},fetchJson=getJson) {
  if(typeof username!=='string'||!githubLoginPattern.test(username)||
     !Number.isInteger(limit)||limit<1||limit>githubActivityLimitMax||
     !Number.isInteger(page)||page<1||page>githubActivityPageMax)
    throw new ReaderError('invalid_input','Use a GitHub login and a page and limit within the supported bounds.');
  const started=performance.now();
  const signal=AbortSignal.timeout(30_000);
  const profileUrl=new URL(api+'/users/'+encodeURIComponent(username));
  const value=await requestJson(profileUrl,signal,fetchJson);
  if(!value||!Number.isSafeInteger(value.id)||value.id<1||value.type!=='User'||
     typeof value.login!=='string'||!githubLoginPattern.test(value.login)||
     value.login.toLowerCase()!==username.toLowerCase()||
     !githubUrlEquals(value.url,api+'/users/'+value.login)||
     !githubUrlEquals(value.html_url,'https://github.com/'+value.login))
    throw githubActivityIdentityMismatch();
  const profile={id:value.id,login:value.login};
  const options={page,limit,signal,fetchJson};
  const followers=await githubPeoplePage(value.login,'followers',options);
  const following=await githubPeoplePage(value.login,'following',options);
  const events=await githubEventsPage(value.login,profile,options);
  const partialReasons=[
    ...(followers.status==='partial'||followers.status==='error'?['followers_incomplete']:[]),
    ...(following.status==='partial'||following.status==='error'?['following_incomplete']:[]),
    ...(events.status==='partial'||events.status==='error'?['events_incomplete']:[]),
  ];
  const anyItems=followers.items.length+following.items.length+events.items.length>0;
  return {source:'github',status:partialReasons.length?'partial':anyItems?'ok':'empty',
    user:{id:profile.id,login:profile.login,source_url:value.html_url},page,limit,followers,following,events,
    ...(partialReasons.length?{partial_reasons:partialReasons}:{}),
    retrieved_at:new Date().toISOString(),duration_ms:+(performance.now()-started).toFixed(1)};
}
