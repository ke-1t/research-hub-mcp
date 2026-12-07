import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderError } from '../network.mjs';
import { getGithubIssueMetadata, searchGithubIssues } from '../github.mjs';

const repository='nodejs/node';
const apiRepository='https://api.github.com/repos/nodejs/node';
const repoMetadata={id:27193779,full_name:repository,private:false,visibility:'public',url:apiRepository,html_url:'https://github.com/nodejs/node'};

function searchFetcher(page,inspect=()=>{}){
  let calls=0;
  return async(url,options)=>{
    calls++;
    if(calls===1){
      assert.equal(url.href,apiRepository);
      return repoMetadata;
    }
    assert.equal(calls,2);
    return inspect(url,options)??page;
  };
}

function fixture(number,{kind='issue',repositoryUrl=apiRepository,title=`Fixture issue ${number}`}={}){
  return {
    id:number+1000,node_id:`${kind==='issue'?'I':'PR'}_fixture_${number}`,
    repository_url:repositoryUrl,url:`${apiRepository}/issues/${number}`,
    html_url:`https://github.com/nodejs/node/${kind==='issue'?'issues':'pull'}/${number}`,
    number,title,state:'open',state_reason:null,created_at:'2026-12-01T10:00:00Z',
    updated_at:'2026-12-02T11:00:00Z',closed_at:null,comments:4,
    labels:[{name:'good first issue'},{name:'needs triage'}],
    pull_request:kind==='issue'?undefined:{url:`${apiRepository}/pulls/${number}`},
    body:'Fixture body must not be returned.',user:{login:'fixture-author'},
  };
}

test('searches one exact public repository page and returns bounded issue/PR metadata only',async()=>{
  const records=[fixture(42),fixture(43,{kind:'pull_request'})];
  const result=await searchGithubIssues({repository,query:'"async hooks"',state:'open',kind:'all',limit:2,page:2},searchFetcher({total_count:7,incomplete_results:false,items:records},(url,{signal})=>{
    assert.equal(url.origin,'https://api.github.com');
    assert.equal(url.pathname,'/search/issues');
    assert.equal(url.searchParams.get('q'),'repo:nodejs/node in:title is:open "async hooks"');
    assert.deepEqual(Object.fromEntries([...url.searchParams].filter(([key])=>key!=='q')),
      {sort:'updated',order:'desc',per_page:'2',page:'2'});
    assert.ok(signal instanceof AbortSignal);
    return {total_count:7,incomplete_results:false,items:records};
  }));
  assert.equal(result.status,'partial');
  assert.equal(result.source,'github');
  assert.equal(result.repository,repository);
  assert.equal(result.repository_id,27193779);
  assert.equal(result.total_count,7);
  assert.equal(result.returned_count,2);
  assert.equal(result.has_more,true);
  assert.equal(result.next_page,3);
  assert.equal(result.items[0].issue_id,1042);
  assert.equal(result.items[0].kind,'issue');
  assert.equal(result.items[1].kind,'pull_request');
  assert.deepEqual(result.items[0].labels,['good first issue','needs triage']);
  assert.equal(result.items[1].source_url,'https://github.com/nodejs/node/pull/43');
  assert.ok(Date.parse(result.retrieved_at));
  assert.ok(Number.isFinite(result.duration_ms));
  assert.equal(Object.hasOwn(result.items[0],'body'),false);
  assert.equal(Object.hasOwn(result.items[0],'user'),false);
});

test('reports empty, provider-incomplete and identity-mismatched search pages explicitly',async()=>{
  const empty=await searchGithubIssues({repository},searchFetcher({total_count:0,incomplete_results:false,items:[]}));
  assert.equal(empty.status,'empty');
  assert.equal(empty.next_page,null);

  const incomplete=await searchGithubIssues({repository},searchFetcher({total_count:1,incomplete_results:true,items:[fixture(51)]}));
  assert.equal(incomplete.status,'partial');
  assert.deepEqual(incomplete.partial_reasons,['provider_incomplete_results']);
  assert.equal(incomplete.next_page,null);

  const mixed=await searchGithubIssues({repository,limit:2},searchFetcher({total_count:2,incomplete_results:false,
    items:[fixture(52),fixture(53,{repositoryUrl:'https://api.github.com/repos/other/project'})]}));
  assert.equal(mixed.status,'partial');
  assert.equal(mixed.omitted_identity_mismatch_count,1);
  assert.deepEqual(mixed.partial_reasons,['identity_mismatch']);
  assert.deepEqual(mixed.items.map(item=>item.number),[52]);

  const bounded=await searchGithubIssues({repository,limit:1,page:100},searchFetcher({total_count:150,incomplete_results:false,items:[fixture(54)]}));
  assert.equal(bounded.status,'partial');
  assert.equal(bounded.has_more,true);
  assert.equal(bounded.next_page,null);
  assert.equal(bounded.paging_limited,true);
  assert.deepEqual(bounded.partial_reasons,['page_limit_reached']);

  const lastPage=Array.from({length:10},(_,i)=>fixture(55+i));
  const final=await searchGithubIssues({repository,limit:10,page:100},searchFetcher({total_count:1000,incomplete_results:false,items:lastPage}));
  assert.equal(final.next_page,null);
  assert.equal(final.status,'ok');
  assert.equal(final.search_window_capped,false);
  const window=await searchGithubIssues({repository,limit:10,page:100},searchFetcher({total_count:1001,incomplete_results:false,items:lastPage}));
  assert.equal(window.status,'partial');
  assert.equal(window.search_window_capped,true);
  assert.equal(window.next_page,null);
  assert.deepEqual(window.partial_reasons,['search_window_limit']);
});

test('reads one issue or pull request by number and rejects a repository or number mismatch',async()=>{
  const pull=fixture(68028,{kind:'pull_request',title:'net: remove abort listener when listen() fails'});
  const result=await getGithubIssueMetadata({repository,issue_number:68028},async(url,{signal})=>{
    assert.equal(url.href,`${apiRepository}/issues/68028`);
    assert.ok(signal instanceof AbortSignal);
    return pull;
  });
  assert.equal(result.status,'ok');
  assert.equal(result.kind,'pull_request');
  assert.equal(result.issue_id,69028);
  assert.equal(result.number,68028);
  assert.equal(result.title,'net: remove abort listener when listen() fails');
  assert.equal(result.comments_count,4);
  assert.equal(result.source_url,'https://github.com/nodejs/node/pull/68028');
  assert.equal(Object.hasOwn(result,'body'),false);
  await assert.rejects(getGithubIssueMetadata({repository,issue_number:68028},async()=>fixture(68029)),
    {kind:'identity_mismatch'});
  await assert.rejects(getGithubIssueMetadata({repository,issue_number:42},async()=>fixture(42,{repositoryUrl:'https://api.github.com/repos/other/project'})),
    {kind:'identity_mismatch'});
});

test('rejects malformed API pages and preserves provider rate-limit errors',async()=>{
  await assert.rejects(searchGithubIssues({repository},searchFetcher({total_count:'many',incomplete_results:false,items:[]})),
    {kind:'invalid_upstream_response'});
  await assert.rejects(searchGithubIssues({repository,query:'repo:other/project'},async()=>assert.fail('request must not run')),
    {kind:'invalid_input'});
  await assert.rejects(searchGithubIssues({repository},searchFetcher(null,async()=>{throw new ReaderError('rate_limited','Fixture',403);})),
    {kind:'rate_limited',upstreamStatus:403});
  await assert.rejects(searchGithubIssues({repository},async()=>({...repoMetadata,private:true})),
    {kind:'upstream_denied'});
  await assert.rejects(searchGithubIssues({repository},async()=>({...repoMetadata,full_name:'other/project'})),
    {kind:'identity_mismatch'});
});

test('reads a bounded page of explicit incoming GitHub issue references on request',async()=>{
  const linked=fixture(43,{kind:'pull_request'});
  const event=(issue)=>({event:'cross-referenced',created_at:'2026-12-03T11:11:11Z',source:{type:'issue',issue}});
  const invalid=fixture(55,{repositoryUrl:'https://api.github.com/repos/other/project'});
  const urls=[];
  const result=await getGithubIssueMetadata({repository,issue_number:42,reference_page:2},async(url,options)=>{
    urls.push(url.href);
    if(urls.length===1)return fixture(42);
    assert.equal(options.withLink,true);
    return {data:[{event:'commented',body:'untrusted comment'},event(linked),event(invalid)],
      link:'<https://api.github.com/ignored?page=3>; rel="next"'};
  });
  assert.deepEqual(urls,[`${apiRepository}/issues/42`,`${apiRepository}/issues/42/timeline?per_page=20&page=2`]);
  assert.equal(result.status,'partial');
  assert.deepEqual(result.references,{status:'partial',page:2,next_page:3,has_more:true,
    events_scanned:3,omitted_count:1,items:[{relation:'referenced_by',number:43,kind:'pull_request',
      source_url:'https://github.com/nodejs/node/pull/43',recorded_at:'2026-12-03T11:11:11Z'}]});
  assert.doesNotMatch(JSON.stringify(result),/untrusted comment|Fixture body|fixture-author|ignored\?page/);
});

test('preserves GitHub issue metadata when optional timeline retrieval is refused',async()=>{
  const result=await getGithubIssueMetadata({repository,issue_number:42,reference_page:1},async(url)=>{
    if(url.pathname.endsWith('/timeline'))throw new ReaderError('rate_limited','fixture',429);
    return fixture(42);
  });
  assert.equal(result.number,42);
  assert.equal(result.status,'partial');
  assert.deepEqual(result.references,{status:'error',page:1,error:{kind:'rate_limited',upstream_status:429}});
});

test('reads an official merge SHA only for the exact merged pull request',async()=>{
  const sha='a'.repeat(40);
  const mergedAt='2026-12-01T10:00:00Z';
  const source='https://github.com/nodejs/node/pull/43';
  const pr={number:43,html_url:source,base:{repo:{full_name:repository,private:false}},merged:true,
    merged_at:mergedAt,body:'not projected'};
  const fetch=async(url)=>{
    if(url.pathname.endsWith('/issues/43'))return fixture(43,{kind:'pull_request'});
    if(url.pathname.endsWith('/events'))return [{event:'merged',created_at:mergedAt,commit_id:sha,
      commit_url:`${apiRepository}/commits/${sha}`}];
    return pr;
  };
  const args={repository,issue_number:43,include_merge_details:true};
  const result=await getGithubIssueMetadata(args,fetch);
  assert.deepEqual(result.merge,{status:'merged',merged_at:mergedAt,commit_status:'verified',merge_commit_sha:sha,
    commit_url:`https://github.com/nodejs/node/commit/${sha}`,source_url:source});
  assert.doesNotMatch(JSON.stringify(result),/not projected/);
  const open=await getGithubIssueMetadata(args,async url=>url.pathname.includes('/issues/')?fetch(url):{...pr,merged:false,merged_at:null});
  assert.deepEqual(open.merge,{status:'unmerged',source_url:source});
  const bad=await getGithubIssueMetadata(args,async url=>url.pathname.includes('/issues/')?fetch(url):{...pr,number:44});
  assert.equal(bad.status,'partial');
  assert.deepEqual(bad.merge,{status:'error',error:{kind:'identity_mismatch'}});
  const missing=await getGithubIssueMetadata(args,async url=>url.pathname.endsWith('/events')?[]:fetch(url));
  assert.equal(missing.status,'partial');
  assert.equal(missing.merge.status,'merged');
  assert.equal(missing.merge.commit_status,'unavailable');
  assert.equal(missing.merge.merge_commit_sha,undefined);
});
