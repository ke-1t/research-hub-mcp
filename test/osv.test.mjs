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
