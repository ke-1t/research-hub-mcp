import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderError } from '../network.mjs';
import { getGithubIssueMetadata, getGithubTagCommitLineage, readGithubUserActivity, searchGithubIssues } from '../github.mjs';

const repository='nodejs/node';
const apiRepository='https://api.github.com/repos/nodejs/node';
const repoMetadata={id:27193779,full_name:repository,private:false,visibility:'public',fork:false,
  url:apiRepository,html_url:'https://github.com/nodejs/node'};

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

function tagReference(tag,object,{repositoryApi=apiRepository}={}){
  return {ref:`refs/tags/${tag}`,url:`${repositoryApi}/git/refs/tags/${tag}`,
    object:{...object,url:`${repositoryApi}/git/${object.type==='tag'?'tags':`${object.type}s`}/${object.sha}`}};
}

function compareFixture(base,head,{status='ahead',ahead_by=1,behind_by=0,mergeBase=base,permalinkUrl}={}){
  return {status,ahead_by,behind_by,base_commit:{sha:base},merge_base_commit:{sha:mergeBase},
    ...(permalinkUrl?{permalink_url:permalinkUrl}:{}),
    commits:[{sha:'patch-data-is-not-read'}],files:[{patch:'patch-data-is-not-read'}]};
}

test('keeps published release metadata independent of exact tag ancestry',async()=>{
  const tag='v1.2.3';
  const sha='a'.repeat(40);
  const published='2025-07-08T09:10:11Z';
  const html=`https://github.com/nodejs/node/releases/tag/${tag}`;
  const endpoint=`${apiRepository}/releases/tags/${tag}`;
  const entry={id:42,tag_name:tag,url:`${apiRepository}/releases/42`,html_url:html,
    draft:false,prerelease:false,published_at:published,body:'unprojected release text'};
  const fetcher=release=>async url=>{
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.includes('/git/ref/tags/'))return tagReference(tag,{sha,type:'commit'});
    if(url.pathname.includes('/compare/'))return compareFixture(sha,sha,{status:'identical',ahead_by:0,behind_by:0});
    assert.equal(url.href,endpoint);
    if(release instanceof Error)throw release;
    return release;
  };
  const args={repository,tag,commit_sha:sha,include_release_metadata:true};
  const positive=await getGithubTagCommitLineage(args,fetcher(entry));
  assert.equal(positive.ancestry.status,'same_commit');
  assert.deepEqual(positive.release,{status:'published',release_id:42,tag,published_at:published,
    prerelease:false,source_url:html,api_url:endpoint});
  assert.doesNotMatch(JSON.stringify(positive),/unprojected release text/);
  const missing=await getGithubTagCommitLineage(args,fetcher(new ReaderError('not_found','fixture',404)));
  assert.equal(missing.status,'ok');
  assert.equal(missing.ancestry.status,'same_commit');
  assert.equal(missing.release.status,'not_found');
  const wrong=await getGithubTagCommitLineage(args,fetcher({...entry,tag_name:'v1.3.0'}));
  assert.equal(wrong.status,'partial');
  assert.equal(wrong.ancestry.status,'same_commit');
  assert.equal(wrong.release.error.kind,'identity_mismatch');
});

test('resolves an exact lightweight tag and reports its full-SHA ancestry and merge base',async()=>{
  const tag='v7.0.5';
  const commitSha='a'.repeat(40);
  const tagSha='b'.repeat(40);
  const comparisonPermalink=`https://github.com/nodejs/node/compare/nodejs:${commitSha.slice(0,7)}...nodejs:${tagSha.slice(0,7)}`;
  const calls=[];
  const result=await getGithubTagCommitLineage({repository,tag,commit_sha:commitSha},async(url,options)=>{
    calls.push(url.href);
    assert.ok(options.signal instanceof AbortSignal);
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.endsWith('/git/ref/tags/v7.0.5'))return tagReference(tag,{type:'commit',sha:tagSha});
    if(url.pathname.includes('/compare/')){
      assert.equal(url.searchParams.get('per_page'),'1');
      assert.equal(url.searchParams.get('page'),'2');
      return compareFixture(commitSha,tagSha,{ahead_by:12,permalinkUrl:comparisonPermalink});
    }
    assert.equal(url.pathname,'/git/ref/tags/v7.0.5');
    return tagReference(tag,{type:'commit',sha:tagSha});
  });
  assert.deepEqual(calls,[apiRepository,
    `${apiRepository}/git/ref/tags/${tag}`,
    `${apiRepository}/compare/${commitSha}...${tagSha}?per_page=1&page=2`,
    `${apiRepository}/git/ref/tags/${tag}`]);
  assert.equal(result.status,'ok');
  assert.equal(result.tag_status,'resolved');
  assert.equal(result.tag_ref.object_type,'commit');
  assert.equal(result.tag_commit_sha,tagSha);
  assert.equal(result.tag_ref_stability,'stable');
  assert.deepEqual(result.ancestry,{status:'ancestor',comparison_status:'ahead',
    base_commit_sha:commitSha,tag_commit_sha:tagSha,merge_base_sha:commitSha,ahead_by:12,behind_by:0,
    source_url:`${apiRepository}/compare/${commitSha}...${tagSha}?per_page=1&page=2`,
    permalink_url:comparisonPermalink});
  assert.deepEqual(result.tag_objects,[]);
  assert.equal(result.repository_is_fork,false);
});

test('dereferences an annotated tag alias by the exact object SHA',async()=>{
  const tag='v1.0.0';
  const tagObjectSha='c'.repeat(40);
  const commitSha='d'.repeat(40);
  const urls=[];
  const result=await getGithubTagCommitLineage({repository,tag,commit_sha:commitSha},async url=>{
    urls.push(url.href);
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.endsWith('/git/ref/tags/v1.0.0'))return tagReference(tag,{type:'tag',sha:tagObjectSha});
    if(url.pathname.endsWith(`/git/tags/${tagObjectSha}`))return {sha:tagObjectSha,tag:'original-tag',
      url:`${apiRepository}/git/tags/${tagObjectSha}`,
      object:{type:'commit',sha:commitSha,url:`${apiRepository}/git/commits/${commitSha}`}};
    if(url.pathname.includes('/compare/'))return compareFixture(commitSha,commitSha,{status:'identical',ahead_by:0,behind_by:0});
    return tagReference(tag,{type:'tag',sha:tagObjectSha});
  });
  assert.deepEqual(urls.slice(0,4),[apiRepository,`${apiRepository}/git/ref/tags/${tag}`,
    `${apiRepository}/git/tags/${tagObjectSha}`,`${apiRepository}/compare/${commitSha}...${commitSha}?per_page=1&page=2`]);
  assert.equal(result.status,'ok');
  assert.equal(result.tag_ref.object_type,'tag');
  assert.equal(result.tag_commit_sha,commitSha);
  assert.deepEqual(result.tag_objects,[{name:'original-tag',sha:tagObjectSha,object_type:'commit',object_sha:commitSha}]);
  assert.equal(result.ancestry.status,'same_commit');
});

test('reports distinct divergent commits as not-ancestor without reading patches',async()=>{
  const commitSha='a'.repeat(40);
  const tagSha='b'.repeat(40);
  const mergeBase='c'.repeat(40);
  const result=await getGithubTagCommitLineage({repository,tag:'v7.0.5',commit_sha:commitSha},async url=>{
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.endsWith('/git/ref/tags/v7.0.5'))return tagReference('v7.0.5',{type:'commit',sha:tagSha});
    if(url.pathname.includes('/compare/'))return compareFixture(commitSha,tagSha,
      {status:'diverged',ahead_by:2,behind_by:3,mergeBase});
    return tagReference('v7.0.5',{type:'commit',sha:tagSha});
  });
  assert.equal(result.status,'ok');
  assert.equal(result.ancestry.status,'not_ancestor');
  assert.equal(result.ancestry.reason,'diverged');
  assert.equal(result.ancestry.base_commit_sha,commitSha);
  assert.equal(result.ancestry.tag_commit_sha,tagSha);
  assert.equal(result.ancestry.merge_base_sha,mergeBase);
  assert.doesNotMatch(JSON.stringify(result),/patch-data-is-not-read/);
});

test('reports a newer commit outside an older tag only for a provider-confirmed behind comparison',async()=>{
  const newerCommit='a'.repeat(40);
  const olderTag='b'.repeat(40);
  const result=await getGithubTagCommitLineage({repository,tag:'v7.0.5',commit_sha:newerCommit},async url=>{
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.endsWith('/git/ref/tags/v7.0.5'))return tagReference('v7.0.5',{type:'commit',sha:olderTag});
    if(url.pathname.includes('/compare/'))return compareFixture(newerCommit,olderTag,
      {status:'behind',ahead_by:0,behind_by:5,mergeBase:olderTag});
    return tagReference('v7.0.5',{type:'commit',sha:olderTag});
  });
  assert.equal(result.status,'ok');
  assert.deepEqual({status:result.ancestry.status,reason:result.ancestry.reason,
    comparison_status:result.ancestry.comparison_status,merge_base_sha:result.ancestry.merge_base_sha},
    {status:'not_ancestor',reason:'tag_is_ancestor',comparison_status:'behind',merge_base_sha:olderTag});
});

test('keeps missing tag and comparison failures distinct from negative ancestry',async()=>{
  const absent=await getGithubTagCommitLineage({repository,tag:'missing',commit_sha:'a'.repeat(40)},async url=>{
    if(url.href===apiRepository)return repoMetadata;
    throw new ReaderError('not_found','fixture',404);
  });
  assert.equal(absent.status,'not_found');
  assert.equal(absent.tag_status,'not_found');
  assert.equal(absent.error.kind,'not_found');
  assert.equal(absent.error.upstream_status,404);
  assert.equal(absent.ancestry.status,'unavailable');

  const tagSha='b'.repeat(40);
  let refReads=0;
  const failedCompare=await getGithubTagCommitLineage({repository,tag:'v7.0.5',commit_sha:'a'.repeat(40)},async url=>{
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.endsWith('/git/ref/tags/v7.0.5')){
      refReads++;
      return tagReference('v7.0.5',{type:'commit',sha:tagSha});
    }
    throw new ReaderError('not_found','fixture',404);
  });
  assert.equal(refReads,2);
  assert.equal(failedCompare.status,'partial');
  assert.deepEqual(failedCompare.partial_reasons,['comparison_unavailable']);
  assert.equal(failedCompare.ancestry.status,'unavailable');
  assert.equal(failedCompare.ancestry.error.kind,'not_found');
  assert.equal(failedCompare.ancestry.error.upstream_status,404);
});

test('marks a tag as moved when its exact ref changes during the comparison',async()=>{
  const commitSha='a'.repeat(40);
  const firstTagSha='b'.repeat(40);
  const movedTagSha='c'.repeat(40);
  let refReads=0;
  const result=await getGithubTagCommitLineage({repository,tag:'v7.0.5',commit_sha:commitSha},async url=>{
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.endsWith('/git/ref/tags/v7.0.5')){
      refReads++;
      return tagReference('v7.0.5',{type:'commit',sha:refReads===1?firstTagSha:movedTagSha});
    }
    if(url.pathname.includes('/compare/'))return compareFixture(commitSha,firstTagSha);
    assert.fail(`unexpected request ${url.href}`);
  });
  assert.equal(result.status,'partial');
  assert.equal(result.tag_ref_stability,'moved');
  assert.deepEqual(result.partial_reasons,['tag_moved']);
  assert.equal(result.tag_commit_sha,firstTagSha);
  assert.equal(result.ancestry.tag_commit_sha,firstTagSha);
});

test('rejects mismatched exact refs and mismatched comparison identities',async()=>{
  const commitSha='a'.repeat(40);
  const tagSha='b'.repeat(40);
  const wrongRef=await getGithubTagCommitLineage({repository,tag:'v7.0.5',commit_sha:commitSha},async url=>{
    if(url.href===apiRepository)return repoMetadata;
    return tagReference('v7.0.50',{type:'commit',sha:tagSha});
  });
  assert.equal(wrongRef.status,'error');
  assert.equal(wrongRef.ancestry.error.kind,'identity_mismatch');

  let refReads=0;
  const wrongCompare=await getGithubTagCommitLineage({repository,tag:'v7.0.5',commit_sha:commitSha},async url=>{
    if(url.href===apiRepository)return repoMetadata;
    if(url.pathname.endsWith('/git/ref/tags/v7.0.5')){
      refReads++;
      return tagReference('v7.0.5',{type:'commit',sha:tagSha});
    }
    if(url.pathname.includes('/compare/'))return compareFixture('d'.repeat(40),tagSha);
    assert.fail(`unexpected request ${url.href}`);
  });
  assert.equal(wrongCompare.status,'partial');
  assert.equal(wrongCompare.ancestry.status,'unavailable');
  assert.equal(wrongCompare.ancestry.error.kind,'identity_mismatch');
});

test('keeps the requested fork as tag authority and returns its parent repository context',async()=>{
  const forkRepository='fork-owner/node-fork';
  const forkApi=`https://api.github.com/repos/${forkRepository}`;
  const parentMetadata={id:41001,full_name:forkRepository,private:false,visibility:'public',fork:true,
    url:forkApi,html_url:`https://github.com/${forkRepository}`,
    parent:{full_name:repository,url:apiRepository,html_url:'https://github.com/nodejs/node'}};
  const commitSha='a'.repeat(40);
  const tagSha='b'.repeat(40);
  const requests=[];
  const result=await getGithubTagCommitLineage({repository:forkRepository,tag:'release/1.0',commit_sha:commitSha},async url=>{
    requests.push(url.href);
    if(url.href===forkApi)return parentMetadata;
    if(url.pathname.endsWith('/git/ref/tags/release/1.0'))
      return tagReference('release/1.0',{type:'commit',sha:tagSha},{repositoryApi:forkApi});
    if(url.pathname.includes('/compare/'))return compareFixture(commitSha,tagSha);
    return tagReference('release/1.0',{type:'commit',sha:tagSha},{repositoryApi:forkApi});
  });
  assert.ok(requests.every(url=>url.includes(forkApi)));
  assert.equal(result.repository_is_fork,true);
  assert.equal(result.repository_parent,repository);
  assert.equal(result.repository,forkRepository);
});

test('requires an exact tag name and full commit SHA before requesting GitHub',async()=>{
  const fail=async()=>assert.fail('request must not run');
  await assert.rejects(getGithubTagCommitLineage({repository,tag:'refs/tags/v1.0.0',commit_sha:'a'.repeat(40)},fail),
    {kind:'invalid_input'});
  await assert.rejects(getGithubTagCommitLineage({repository,tag:'v1.0.0',commit_sha:'a'.repeat(39)},fail),
    {kind:'invalid_input'});
});


test('reads bounded public GitHub activity and verifies repository, issue and release IDs',async()=>{
 const profile={id:583231,login:'octocat',type:'User',url:'https://api.github.com/users/octocat',html_url:'https://github.com/octocat'};
 const follower={id:7,login:'other-user',type:'User',url:'https://api.github.com/users/other-user',html_url:'https://github.com/other-user'};
 const issue=fixture(42);
 const release={id:700,tag_name:'v1.2.3',url:apiRepository+'/releases/700',
   html_url:'https://github.com/nodejs/node/releases/tag/v1.2.3',draft:false};
 const actor={id:profile.id,login:profile.login};
 const repo={id:repoMetadata.id,name:repository,url:apiRepository};
 const event=(id,type,payload)=>({id:String(id),type,actor,repo,payload,public:true,created_at:'2026-12-09T12:00:00Z'});
 const events=[
  event(1,'IssuesEvent',{action:'opened',issue}),
  event(2,'ReleaseEvent',{action:'published',release}),
  event(3,'PushEvent',{repository_id:repo.id,ref:'refs/heads/main'}),
 ];
 const calls=[];
 const result=await readGithubUserActivity({username:'octocat',limit:3,page:1},async(url,options={})=>{
  calls.push(url.href);
  if(url.pathname==='/users/octocat')return profile;
  if(url.pathname==='/users/octocat/followers'){
   assert.equal(options.withLink,true);
   return {data:[follower],link:'<https://api.github.com/ignored?page=2>; rel="next"'};
  }
  if(url.pathname==='/users/octocat/following')return {data:[],link:null};
  if(url.pathname==='/users/octocat/events/public')return {data:events,link:null};
  if(url.pathname==='/repositories/'+repo.id)return repoMetadata;
  if(url.href===apiRepository+'/issues/42')return issue;
  if(url.href===apiRepository+'/releases/700')return release;
  assert.fail('Unexpected GitHub request: '+url.href);
 });
 assert.equal(result.source,'github');
 assert.equal(result.status,'partial');
 assert.equal(result.user.source_url,profile.html_url);
 assert.equal(result.followers.status,'partial');
 assert.equal(result.followers.next_page,2);
 assert.deepEqual(result.followers.items,[{id:7,login:'other-user',type:'User',source_url:follower.html_url}]);
 assert.equal(result.following.status,'empty');
 assert.equal(result.events.status,'ok');
 assert.deepEqual(result.events.items.map(item=>item.type),['IssuesEvent','ReleaseEvent','PushEvent']);
 assert.deepEqual(result.events.items[0].reference,{kind:'issue',id:issue.id,number:42,source_url:issue.html_url});
 assert.deepEqual(result.events.items[1].reference,{kind:'release',id:700,tag:'v1.2.3',source_url:release.html_url});
 assert.equal(result.events.items[2].repository.id,repo.id);
 assert.equal(calls[0],'https://api.github.com/users/octocat');
 assert.ok(!calls.includes('https://api.github.com/ignored?page=2'));
});

test('omits GitHub public events when repository or linked issue IDs disagree',async()=>{
 const profile={id:583231,login:'octocat',type:'User',url:'https://api.github.com/users/octocat',html_url:'https://github.com/octocat'};
 const actor={id:profile.id,login:profile.login};
 const repo={id:999,name:repository,url:apiRepository};
 const event={id:'50',type:'IssuesEvent',actor,repo,payload:{action:'opened',issue:fixture(42)},public:true,
   created_at:'2026-12-09T12:00:00Z'};
 const result=await readGithubUserActivity({username:'octocat',limit:1},async url=>{
  if(url.pathname==='/users/octocat')return profile;
  if(url.pathname==='/users/octocat/followers'||url.pathname==='/users/octocat/following')return {data:[],link:null};
  if(url.pathname==='/users/octocat/events/public')return {data:[event],link:null};
  if(url.pathname==='/repositories/999')return repoMetadata;
  assert.fail('A repository ID mismatch must stop before item lookup.');
 });
 assert.equal(result.events.status,'partial');
 assert.deepEqual(result.events.omitted,{identity_mismatch:1});
 assert.deepEqual(result.events.items,[]);
});

test('omits a GitHub pull request event when its public PR detail disagrees',async()=>{
 const profile={id:583231,login:'octocat',type:'User',url:'https://api.github.com/users/octocat',html_url:'https://github.com/octocat'};
 const actor={id:profile.id,login:profile.login};
 const pr={id:9343,number:43,url:apiRepository+'/pulls/43',issue_url:apiRepository+'/issues/43',
  html_url:'https://github.com/nodejs/node/pull/43'};
 const repo={id:repoMetadata.id,name:repository,url:apiRepository};
 const event={id:'51',type:'PullRequestEvent',actor,repo,payload:{action:'opened',pull_request:{id:pr.id,number:pr.number,url:pr.url}},public:true,
   created_at:'2026-12-09T12:00:00Z'};
 for(const different of [
  {id:pr.id+1},
  {number:pr.number+1},
  {html_url:'https://github.com/other/node/pull/43'},
 ]){
  let pullReads=0;
  const result=await readGithubUserActivity({username:'octocat',limit:1},async url=>{
   if(url.pathname==='/users/octocat')return profile;
   if(url.pathname==='/users/octocat/followers'||url.pathname==='/users/octocat/following')return {data:[],link:null};
   if(url.pathname==='/users/octocat/events/public')return {data:[event],link:null};
   if(url.pathname==='/repositories/'+repo.id)return repoMetadata;
   if(url.href===pr.url){pullReads++;return {...pr,...different};}
   assert.fail('Unexpected GitHub request: '+url.href);
  });
  assert.equal(result.events.status,'partial');
  assert.equal(result.events.items.length,0);
  assert.equal(result.events.omitted.identity_mismatch,1);
  assert.equal(pullReads,1);
 }
});

test('keeps PR and issue ID namespaces distinct for events with the same PR number',async()=>{
 const profile={id:583231,login:'octocat',type:'User',url:'https://api.github.com/users/octocat',html_url:'https://github.com/octocat'};
 const repo={id:repoMetadata.id,name:repository,url:apiRepository};
 const issue=fixture(43,{kind:'pull_request'});
 const pull={id:9343,number:43,html_url:issue.html_url,url:apiRepository+'/pulls/43',issue_url:issue.url};
 const slimPull={id:pull.id,number:pull.number,url:pull.url,head:{ref:'feature'},base:{ref:'main'}};
 const event=(id,type,payload)=>({id,type,actor:{id:profile.id,login:profile.login},repo,payload,
  public:true,created_at:'2026-12-09T12:00:00Z'});
 const requests=[];
 const result=await readGithubUserActivity({username:'octocat',limit:5},async url=>{
  requests.push(url.href);
  if(url.pathname==='/users/octocat')return profile;
  if(url.pathname==='/users/octocat/followers'||url.pathname==='/users/octocat/following')return {data:[],link:null};
  if(url.pathname==='/users/octocat/events/public')return {link:null,data:[
    event('91','PullRequestReviewEvent',{pull_request:slimPull}),
    event('92','IssueCommentEvent',{issue}),
    event('93','PullRequestEvent',{pull_request:{...slimPull,html_url:'https://github.com/other/node/pull/43'}}),
    event('94','PullRequestReviewCommentEvent',{pull_request:{...slimPull,url:'https://api.github.com/repos/other/node/pulls/43'}}),
    event('95','PullRequestReviewCommentEvent',{pull_request:{...slimPull,html_url:pull.html_url}}),
  ]};
  if(url.pathname==='/repositories/'+repo.id)return repoMetadata;
  if(url.href===pull.url)return pull;
  if(url.href===issue.url)return issue;
  assert.fail('Unexpected GitHub request: '+url.href);
 });
 assert.deepEqual(result.events.items.map(item=>[item.id,item.reference.id,item.reference.id_kind]),[
  ['91',pull.id,'pull_request'],['92',issue.id,'issue'],['95',pull.id,'pull_request'],
 ]);
 assert.equal(result.events.items[0].reference.source_url,pull.html_url);
 assert.equal(result.events.omitted.identity_mismatch,2);
 assert.ok(requests.includes(pull.url)&&requests.includes(issue.url));
});

test('checks each event name against the resolved repository ID in both event orders',async()=>{
 const profile={id:583231,login:'octocat',type:'User',url:'https://api.github.com/users/octocat',html_url:'https://github.com/octocat'};
 const event=(id,name)=>({id,type:'PushEvent',actor:{id:profile.id,login:profile.login},payload:{},public:true,
  repo:{id:repoMetadata.id,name,url:'https://api.github.com/repos/'+name},created_at:'2026-12-09T12:00:00Z'});
 const stale=event('491','nodejs/old-node');
 const current=event('492',repository);
 for(const events of [[stale,current],[current,stale]]){
  let repoReads=0;
  const result=await readGithubUserActivity({username:'octocat',limit:2},async url=>{
   if(url.pathname==='/users/octocat')return profile;
   if(url.pathname==='/users/octocat/followers'||url.pathname==='/users/octocat/following')return {data:[],link:null};
   if(url.pathname==='/users/octocat/events/public')return {data:events,link:null};
   if(url.pathname==='/repositories/'+repoMetadata.id){repoReads++;return repoMetadata;}
   assert.fail('Unexpected GitHub request: '+url.href);
  });
  assert.equal(repoReads,1);
  assert.deepEqual(result.events.items.map(item=>item.id),['492']);
  assert.equal(result.events.omitted.identity_mismatch,1);
 }
});

test('rejects a mismatched GitHub user identity and bounds activity pages',async()=>{
 await assert.rejects(readGithubUserActivity({username:'octo cat'},async()=>assert.fail('Invalid login must not fetch')),
  {kind:'invalid_input'});
 await assert.rejects(readGithubUserActivity({username:'octocat'},async()=>({
  id:7,login:'different',type:'User',url:'https://api.github.com/users/different',html_url:'https://github.com/different',
 })),{kind:'identity_mismatch'});
 await assert.rejects(readGithubUserActivity({username:'octocat',page:61},async()=>assert.fail('Out of range page must not fetch')),
  {kind:'invalid_input'});
});
