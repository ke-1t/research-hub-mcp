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
