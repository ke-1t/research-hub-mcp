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
