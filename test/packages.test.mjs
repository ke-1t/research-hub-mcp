import assert from 'node:assert/strict';
import {test} from 'node:test';
import {getPackageMetadata} from '../packages.mjs';
import {ReaderError} from '../network.mjs';

test('reads an exact npm package version without returning a download or publisher details', async()=>{
  const result=await getPackageMetadata({ecosystem:'npm',name:'@fixture/sdk',version:'1.2.3'},async(url,options)=>{
    assert.equal(url.href,'https://registry.npmjs.org/%40fixture%2Fsdk/1.2.3');
    assert.ok(options.signal instanceof AbortSignal);
    assert.match(options.userAgent,/github\.com\/ke-1t\/research-hub-mcp/);
    return {name:'@fixture/sdk',version:'1.2.3',license:'MIT',engines:{node:'>=18'},
      repository:{url:'git+https://github.com/example/fixture.git'},
      maintainers:[{email:'fixture@example.invalid'}],dist:{tarball:'https://example.invalid/not-returned.tgz'}};
  });
  assert.equal(result.status,'ok');
  assert.equal(result.source_url,'https://www.npmjs.com/package/@fixture/sdk/v/1.2.3');
  assert.equal(result.registry_url,'https://registry.npmjs.org/%40fixture%2Fsdk/1.2.3');
  assert.equal(result.declared_repository_url,'https://github.com/example/fixture');
  assert.equal(result.declared_license,'MIT');
  assert.deepEqual(result.runtime_requirement,{runtime:'node',requirement:'>=18'});
  assert.equal(result.published_at,null);
  assert.doesNotMatch(JSON.stringify(result),/example\.invalid|tarball|maintainers/);
});

test('keeps the case of legacy npm names and requires the returned name to match',async()=>{
  const input={ecosystem:'npm',name:'FixtureLegacy',version:'1.0.0'};
  const result=await getPackageMetadata(input,async url=>{
    assert.equal(url.pathname,'/FixtureLegacy/1.0.0');
    return {name:input.name,version:input.version};
  });
  assert.equal(result.name,'FixtureLegacy');
  await assert.rejects(getPackageMetadata(input,async()=>({name:'fixturelegacy',version:'1.0.0'})),
    {kind:'identity_mismatch'});
});

test('checks PyPI normalized names and preserves explicit yank and upload metadata',async()=>{
  const result=await getPackageMetadata({ecosystem:'pypi',name:'Fixture_Pkg',version:'2.0.0rc1'},async url=>{
    assert.equal(url.href,'https://pypi.org/pypi/fixture-pkg/2.0.0rc1/json');
    return {info:{name:'Fixture.Pkg',version:'2.0.0rc1',license_expression:'MIT OR Apache-2.0',
      yanked:true,requires_python:'>=3.9',project_urls:{Source:'https://github.com/example/python-fixture'}},
      urls:[{upload_time_iso_8601:'2025-01-03T00:00:00Z'},{upload_time_iso_8601:'2025-01-02T01:02:03Z'}]};
  });
  assert.equal(result.name,'Fixture.Pkg');
  assert.equal(result.yanked,true);
  assert.equal(result.first_artifact_uploaded_at,'2025-01-02T01:02:03Z');
  assert.equal(result.published_at,null);
  assert.equal(result.declared_repository_url,'https://github.com/example/python-fixture');
});

test('reads a crates.io release and treats query-bearing declared links as missing',async()=>{
  const result=await getPackageMetadata({ecosystem:'crates.io',name:'example',version:'1.0.0'},async url=>{
    assert.equal(url.href,'https://crates.io/api/v1/crates/example/1.0.0');
    return {version:{crate:'example',num:'1.0.0',created_at:'2025-01-01T12:00:00Z',
      license:'MIT',rust_version:'1.56',yanked:false,repository:'https://github.com/ex/repo?token=synthetic'}};
  });
  assert.equal(result.status,'ok');
  assert.equal(result.published_at,'2025-01-01T12:00:00Z');
  assert.equal(result.yanked,false);
  assert.equal(result.declared_repository_url,null);
  assert.ok(result.missing_fields.includes('declared_repository_url'));
});

test('rejects URL-like input, version aliases and upstream identity mismatches',async()=>{
  let calls=0;
  const fetcher=async()=>{calls++;return {name:'other',version:'1.2.3'};};
  for(const args of [
    {ecosystem:'npm',name:'https://example.org/fixture',version:'1.2.3'},
    {ecosystem:'pypi',name:'fixture',version:'1/2'},
    {ecosystem:'npm',name:'fixture',version:'latest'},
    {ecosystem:'crates.io',name:'fixture',version:'1.0.0?key=test'},
  ]) await assert.rejects(getPackageMetadata(args,fetcher),{kind:'invalid_input'});
  assert.equal(calls,0);
  await assert.rejects(getPackageMetadata({ecosystem:'npm',name:'fixture',version:'1.2.3'},fetcher),
    {kind:'identity_mismatch'});
  await assert.rejects(getPackageMetadata({ecosystem:'npm',name:'fixture',version:'1.2.3'},async()=>
    ({name:'fixture',version:'1.2.4'})),{kind:'identity_mismatch'});
  await assert.rejects(getPackageMetadata({ecosystem:'npm',name:'fixture',version:'1.2.3'},async()=>null),
    {kind:'invalid_upstream_response'});
});

test('keeps official denial, missing, throttling and timeout distinct',async()=>{
  const input={ecosystem:'npm',name:'fixture',version:'1.2.3'};
  for(const [kind,status] of [['upstream_denied',403],['not_found',404],['rate_limited',429],['timeout',undefined]]){
    await assert.rejects(getPackageMetadata(input,async()=>{throw new ReaderError(kind,'fixture',status);}),
      error=>error.kind===kind&&error.upstreamStatus===status);
  }
});

test('opt-in npm publication time is matched to the exact upstream package and version',async()=>{
  const pkg={ecosystem:'npm',name:'fixture',version:'1.2.3',include_npm_publication_time:true};
  const published='2025-01-02T03:04:00Z';
  const at='https://registry.npmjs.org/fixture';
  const data={name:pkg.name,time:{[pkg.version]:published,modified:'2025-02-02T00:00:00Z'}};
  const result=await getPackageMetadata(pkg,async url=>{
    if(url.href===at+'/1.2.3')return {name:pkg.name,version:pkg.version};
    assert.equal(url.href,at);
    return data;
  });
  assert.equal(result.published_at,published);
  assert.deepEqual(result.publication,{status:'ok',source_url:at});

  const failed=await getPackageMetadata(pkg,async url=>{
    if(url.href===at+'/1.2.3')return {name:pkg.name,version:pkg.version};
    throw new ReaderError('response_too_large','fixture');
  });
  assert.equal(failed.version,pkg.version);
  assert.equal(failed.status,'partial');
  assert.equal(failed.published_at,null);
  assert.deepEqual(failed.publication.error,{kind:'response_too_large'});
});
