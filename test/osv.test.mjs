import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ReaderError} from '../network.mjs';
import {readSoftwareAdvisory} from '../osv.mjs';

const id='GHSA-2h2h-2j2j-2m2m';
const fix='https://github.com/example/fixture/commit/'+'a'.repeat(40);
const sample={
  id,aliases:['CVE-2000-0001'],modified:'2025-01-02T00:00:00Z',published:'2025-01-01T00:00:00Z',
  details:'Untrusted advisory narrative does not belong in the output.',
  affected:[{package:{ecosystem:'npm',name:'fixture'},ranges:[
    {type:'SEMVER',events:[{introduced:'0'},{fixed:'1.2.3'}]},
    {type:'SEMVER',events:[{introduced:'2.0.0'},{fixed:'2.0.2'}]},
  ]}],
  references:[{type:'FIX',url:fix},{type:'WEB',url:'https://example.invalid/replace'},
    {type:'FIX',url:'https://github.com/example/fixture/commit/'+'b'.repeat(40)+'?credential=synthetic'}],
};

test('reads exact OSV IDs and retains separate provider-reported version ranges',async()=>{
  const result=await readSoftwareAdvisory({id},async(url,options)=>{
    assert.equal(url.href,'https://api.osv.dev/v1/vulns/'+id);
    assert.ok(options.signal instanceof AbortSignal);
    return sample;
  });
  assert.equal(result.status,'ok');
  assert.equal(result.advisory_id,id);
  assert.equal(result.source_url,'https://osv.dev/vulnerability/'+id);
  assert.equal(result.withdrawn_at,null);
  assert.deepEqual(result.affected,[{ecosystem:'npm',name:'fixture',ranges:sample.affected[0].ranges}]);
  assert.deepEqual(result.fix_commit_urls,[fix]);
  assert.doesNotMatch(JSON.stringify(result),/narrative|example\.invalid|synthetic/);
});

test('preserves withdrawal and reports bounded and unsupported affected data',async()=>{
  const result=await readSoftwareAdvisory({id},async()=>({
    ...sample,withdrawn:'2025-01-03T00:00:00Z',
    affected:[...Array.from({length:12},()=>sample.affected[0]),
      {package:{ecosystem:'npm',name:'other'},ranges:[{type:'UNKNOWN',events:[]}]}],
  }));
  assert.equal(result.status,'partial');
  assert.equal(result.withdrawn_at,'2025-01-03T00:00:00Z');
  assert.equal(result.affected_count,13);
  assert.equal(result.affected.length,10);
  assert.equal(result.truncated,true);
  const invalid=await readSoftwareAdvisory({id},async()=>({...sample,affected:[{package:{name:'invalid'}}]}));
  assert.equal(invalid.status,'partial');
  assert.equal(invalid.invalid_count,1);
});

test('separates withdrawal state from successful advisory retrieval',async()=>{
  const withdrawnAt='2025-01-03T00:00:00Z';
  const withdrawn=await readSoftwareAdvisory({id},async()=>({...sample,withdrawn:withdrawnAt}));
  assert.equal(withdrawn.status,'ok');
  assert.equal(withdrawn.withdrawn_at,withdrawnAt);
  assert.equal(withdrawn.withdrawal_state,'withdrawn');
  const unmarked=await readSoftwareAdvisory({id},async()=>sample);
  assert.equal(unmarked.status,'ok');
  assert.equal(unmarked.withdrawn_at,null);
  assert.equal(unmarked.withdrawal_state,'not_marked_withdrawn');
});

test('reports alias omissions and duplicates without silently treating them as complete',async()=>{
  const aliases=['CVE-2000-0001','CVE-2000-0001','not a valid advisory id',
    ...Array.from({length:10},(_,index)=>`CVE-2000-${String(index+2).padStart(4,'0')}`)];
  const result=await readSoftwareAdvisory({id},async()=>({...sample,aliases}));
  assert.equal(result.status,'partial');
  assert.equal(result.alias_input_count,13);
  assert.equal(result.alias_invalid_count,1);
  assert.equal(result.alias_duplicate_count,1);
  assert.equal(result.alias_omitted_count,3);
  assert.equal(result.aliases.length,10);
  assert.equal(result.truncated,true);
  const malformedAliases=await readSoftwareAdvisory({id},async()=>({...sample,aliases:'CVE-2000-0001'}));
  assert.equal(malformedAliases.status,'partial');
  assert.equal(malformedAliases.alias_input_count,null);
  assert.equal(malformedAliases.alias_invalid_count,1);
  assert.equal(malformedAliases.alias_omitted_count,1);
});

test('preserves an explicit OSV infinity limit without accepting it as a fix',async()=>{
  const read=events=>readSoftwareAdvisory({id},async()=>({...sample,
    affected:[{package:{ecosystem:'npm',name:'fixture'},ranges:[{type:'SEMVER',events}]}],
  }));
  const openEnded=await read([{introduced:'1.0.0'},{limit:'*'}]);
  assert.equal(openEnded.status,'ok');
  assert.deepEqual(openEnded.affected[0].ranges[0].events,[{introduced:'1.0.0'},{limit:'*'}]);
  const invalid=await read([{introduced:'1.0.0'},{fixed:'*'}]);
  assert.equal(invalid.status,'partial');
  assert.equal(invalid.invalid_count,1);
});

test('preserves affected ranges and flags contradictory OSV event timelines',async()=>{
  const affected=[{package:{ecosystem:'npm',name:'fixture'},ranges:[
    {type:'UNKNOWN',events:[]},
    {type:'SEMVER',events:[{fixed:'1.2.3'},{last_affected:'1.2.4'}]},
    {type:'GIT',repo:'https://github.com/example/fixture',events:[{fixed:'a'.repeat(40)}]},
  ]}];
  const result=await readSoftwareAdvisory({id},async()=>({...sample,affected}));
  assert.equal(result.status,'partial');
  assert.equal(result.truncated,false);
  assert.equal(result.invalid_count,1);
  assert.equal(result.range_schema_issue_count,3);
  assert.deepEqual(result.affected[0].ranges,[
    affected[0].ranges[1],
    {type:'GIT',repository_url:'https://github.com/example/fixture',events:affected[0].ranges[2].events},
  ]);
  assert.deepEqual(result.affected[0].range_schema_issues,[
    {range_index:0,codes:['missing_introduced','mixed_fixed_and_last_affected']},
    {range_index:1,codes:['missing_introduced']},
  ]);
});

test('does not infer a missing introduced event beyond the range projection cap',async()=>{
  const events=[...Array.from({length:24},(_,index)=>({limit:`v${index}`})),{introduced:'0'}];
  const result=await readSoftwareAdvisory({id},async()=>({...sample,affected:[{
    package:{ecosystem:'npm',name:'fixture'},ranges:[{type:'ECOSYSTEM',events}],
  }]}));
  assert.equal(result.status,'partial');
  assert.equal(result.truncated,true);
  assert.equal(result.affected[0].ranges[0].events.length,24);
  assert.equal(result.affected[0].range_schema_issues,undefined);
  assert.equal(result.range_schema_issue_count,0);
});

test('accepts case-sensitive OSV IDs and keeps Git ranges without a package',async()=>{
  const vendorId='exampleSU-SU-2000:0001-1';
  const repo='https://github.com/example/fixture';
  const events=[{introduced:'0'},{fixed:'a'.repeat(40)}];
  const advisory={...sample,id:vendorId,affected:[{ranges:[{type:'GIT',repo,events}]}]};
  const result=await readSoftwareAdvisory({id:vendorId},async url=>{
    assert.equal(url.pathname,'/v1/vulns/'+encodeURIComponent(vendorId));
    return advisory;
  });
  assert.equal(result.status,'ok');
  assert.deepEqual(result.affected,[{ecosystem:null,name:null,
    ranges:[{type:'GIT',repository_url:repo,events}]}]);
  const invalid=await readSoftwareAdvisory({id:vendorId},async()=>({
    ...advisory,affected:[{ranges:[
      {type:'GIT',repo:repo+'?token=synthetic',events},
      {type:'SEMVER',events:[{introduced:'0'}]},
    ]}],
  }));
  assert.equal(invalid.status,'partial');
  assert.equal(invalid.invalid_count,2);
  assert.deepEqual(invalid.affected,[]);
});

test('distinguishes identity, malformed, not found and rate limit failures',async()=>{
  await assert.rejects(readSoftwareAdvisory({id:'https://osv.dev/'+id},async()=>assert.fail('unexpected request')),
    {kind:'invalid_input'});
  await assert.rejects(readSoftwareAdvisory({id},async()=>({...sample,id:'CVE-2000-0001'})),
    {kind:'identity_mismatch'});
  await assert.rejects(readSoftwareAdvisory({id},async()=>({...sample,withdrawn:'bad date'})),
    {kind:'invalid_upstream_response'});
  for(const [kind,http] of [['not_found',404],['upstream_denied',403],['rate_limited',429]]){
    await assert.rejects(readSoftwareAdvisory({id},async()=>{throw new ReaderError(kind,'fixture',http);}),{kind});
  }
});

test('keeps explicit GitHub web provenance separate from OSV FIX references',async()=>{
  const pull='https://github.com/example/fixture/pull/29';
  const commit='https://github.com/example/fixture/commit/'+'b'.repeat(40);
  const result=await readSoftwareAdvisory({id},async()=>({...sample,references:[
    {type:'WEB',url:pull},{type:'WEB',url:commit},{type:'WEB',url:pull},
    {type:'WEB',url:pull+'?token=synthetic'},{type:'WEB',url:pull+'/files'},
    {type:'WEB',url:'https://other.example/example/fixture/pull/29'},{type:'FIX',url:fix},
  ]}));
  assert.deepEqual(result.github_web_references,[
    {type:'WEB',kind:'pull_request',url:pull},{type:'WEB',kind:'commit',url:commit},
  ]);
  assert.deepEqual(result.fix_commit_urls,[fix]);
});
