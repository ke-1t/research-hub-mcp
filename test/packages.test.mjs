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
  assert.equal(result.artifact_metadata,undefined);
  assert.doesNotMatch(JSON.stringify(result),/example\.invalid|tarball|maintainers/);
});

test('adds bounded npm archive metadata only when explicitly requested',async()=>{
  const input={ecosystem:'npm',name:'@fixture/sdk',version:'1.2.3',include_npm_publication_time:true,
    include_artifact_metadata:true};
  const publication='2025-01-02T03:04:00.000Z';
  const tarball='https://registry.npmjs.org/@fixture/sdk/-/sdk-1.2.3.tgz';
  const attestation='https://registry.npmjs.org/-/npm/v1/attestations/%40fixture%2fsdk@1.2.3';
  const integrity='sha512-'+Buffer.alloc(64,7).toString('base64');
  let calls=0;
  const result=await getPackageMetadata(input,async url=>{
    calls++;
    if(url.pathname.endsWith('/1.2.3'))return {name:input.name,version:input.version,
      dist:{integrity,shasum:'a'.repeat(40),tarball,unpackedSize:4096,fileCount:7,
        attestations:{url:attestation,provenance:{predicateType:'https://slsa.dev/provenance/v1'}}},
      repository:{url:'git+https://github.com/example/sdk.git'}};
    return {name:input.name,time:{[input.version]:publication}};
  });
  assert.equal(calls,2);
  assert.equal(result.status,'ok');
  assert.equal(result.published_at,publication);
  assert.deepEqual(result.artifact_metadata,{
    status:'ok',registry_url:'https://registry.npmjs.org/%40fixture%2Fsdk/1.2.3',
    record_binding:'exact_package_version',digest_provenance:'registry_declared',
    source_repository_binding:'not_verified',archive_bytes_fetched:false,artifact_count:1,
    returned_count:1,omitted_count:0,truncated:false,
    artifacts:[{filename:'sdk-1.2.3.tgz',artifact_type:'tarball',archive_url:tarball,uploaded_at:publication,
      archive_size_bytes:null,unpacked_size_bytes:4096,file_count:7,
      declared_digests:[
        {algorithm:'sha512',encoding:'base64',value:Buffer.alloc(64,7).toString('base64'),registry_field:'dist.integrity'},
        {algorithm:'sha1',encoding:'hex',value:'a'.repeat(40),registry_field:'dist.shasum'},
      ]}],
    attestation_reference:{status:'not_fetched',url:attestation,predicate_type:'https://slsa.dev/provenance/v1'},
    declared_git_head:null,
  });
  assert.doesNotMatch(JSON.stringify(result.artifact_metadata),/maintainers|publisher|signature_verified/);
});

test('requires the exact npm archive path and labels registry gitHead unverified',async()=>{
  const version='1.0.0',gitHead='a'.repeat(40);
  const valid=await getPackageMetadata({ecosystem:'npm',name:'fixture',version,include_artifact_metadata:true},async()=>({
    name:'fixture',version,gitHead,dist:{integrity:'sha512-'+Buffer.alloc(64,1).toString('base64'),
      tarball:'https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz'},
  }));
  assert.equal(valid.artifact_metadata.status,'ok');
  assert.deepEqual(valid.artifact_metadata.declared_git_head,
    {value:gitHead,source:'npm_registry_gitHead',verification:'unverified'});
  assert.equal(valid.artifact_metadata.artifacts[0].filename,'fixture-1.0.0.tgz');

  for(const tarball of [
    'https://registry.npmjs.org/fixture/extra/-/fixture-1.0.0.tgz',
    'https://registry.npmjs.org/fixture/-/fixture-1.0.1.tgz',
    'https://registry.npmjs.org/fixture/-/other-1.0.0.tgz',
    'https://example.invalid/fixture/-/fixture-1.0.0.tgz',
    undefined,
  ]){
    const result=await getPackageMetadata({ecosystem:'npm',name:'fixture',version,include_artifact_metadata:true},async()=>({
      name:'fixture',version,gitHead,dist:{integrity:'sha512-'+Buffer.alloc(64,1).toString('base64'),tarball},
    }));
    assert.equal(result.status,'partial',tarball);
    assert.equal(result.artifact_metadata.artifacts[0].declared_digests.length,1);
    assert.equal(result.artifact_metadata.artifacts[0].archive_url,null);
    assert.equal(result.artifact_metadata.artifacts[0].filename,null);
  }

  const invalidGitHead=await getPackageMetadata({ecosystem:'npm',name:'fixture',version,include_artifact_metadata:true},async()=>({
    name:'fixture',version,gitHead:'a'.repeat(39),dist:{integrity:'sha512-'+Buffer.alloc(64,1).toString('base64'),
      tarball:'https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz'},
  }));
  assert.equal(invalidGitHead.artifact_metadata.declared_git_head,null);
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

test('returns PyPI per-file digests, upload times, sizes and only official archive URLs',async()=>{
  const result=await getPackageMetadata({ecosystem:'pypi',name:'idna',version:'3.15',include_artifact_metadata:true},async url=>{
    assert.equal(url.href,'https://pypi.org/pypi/idna/3.15/json');
    const sha='a'.repeat(64),blake='b'.repeat(64);
    return {info:{name:'idna',version:'3.15'},urls:[
      {filename:'idna-3.15-py3-none-any.whl',packagetype:'bdist_wheel',size:72340,
        upload_time_iso_8601:'2026-05-12T22:45:55.733813Z',
        url:'https://files.pythonhosted.org/packages/aa/idna-3.15-py3-none-any.whl',
        digests:{sha256:sha,blake2b_256:blake,md5:'c'.repeat(32)},yanked:false},
      {filename:'idna-3.15.tar.gz',packagetype:'sdist',size:199245,
        upload_time_iso_8601:'2026-05-12T22:45:57.011321Z',
        url:'https://files.pythonhosted.org/packages/bb/idna-3.15.tar.gz',
        digests:{sha256:'d'.repeat(64)},yanked:false},
    ],vulnerabilities:[{id:'GHSA-fixture',details:'advisory metadata is not package artifact metadata'}]};
  });
  const metadata=result.artifact_metadata;
  assert.equal(result.status,'ok');
  assert.equal(metadata.status,'ok');
  assert.equal(metadata.source_repository_binding,'not_verified');
  assert.equal(metadata.archive_bytes_fetched,false);
  assert.equal(metadata.artifact_count,2);
  assert.deepEqual(metadata.artifacts.map(item=>[item.filename,item.artifact_type,item.uploaded_at,item.archive_size_bytes]),[
    ['idna-3.15-py3-none-any.whl','bdist_wheel','2026-05-12T22:45:55.733813Z',72340],
    ['idna-3.15.tar.gz','sdist','2026-05-12T22:45:57.011321Z',199245],
  ]);
  assert.deepEqual(metadata.artifacts[0].declared_digests.map(item=>item.algorithm),['md5','sha256','blake2b_256']);
  assert.ok(metadata.artifacts.every(item=>item.archive_url.startsWith('https://files.pythonhosted.org/')));
  assert.equal(Object.hasOwn(metadata,'vulnerabilities'),false);
  assert.doesNotMatch(JSON.stringify(metadata),/GHSA-fixture|advisory metadata/);
});

test('bounds PyPI artifact arrays and marks a truncated release partial',async()=>{
  const result=await getPackageMetadata({ecosystem:'pypi',name:'fixture',version:'1.0.0',include_artifact_metadata:true},async()=>({
    info:{name:'fixture',version:'1.0.0'},urls:Array.from({length:21},(_,index)=>{
      const filename=`fixture-${index}.whl`;
      return {filename,packagetype:'bdist_wheel',size:1,upload_time_iso_8601:'2025-01-01T00:00:00Z',
        url:`https://files.pythonhosted.org/packages/${filename}`,digests:{sha256:'a'.repeat(64)}};
    }),
  }));
  assert.equal(result.status,'partial');
  assert.equal(result.artifact_metadata.status,'partial');
  assert.equal(result.artifact_metadata.artifact_count,21);
  assert.equal(result.artifact_metadata.returned_count,20);
  assert.equal(result.artifact_metadata.omitted_count,1);
  assert.equal(result.artifact_metadata.truncated,true);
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

test('returns the exact crates.io checksum and release time without fetching the crate',async()=>{
  const result=await getPackageMetadata({ecosystem:'crates.io',name:'serde',version:'1.0.228',include_artifact_metadata:true},async url=>{
    assert.equal(url.href,'https://crates.io/api/v1/crates/serde/1.0.228');
    return {version:{crate:'serde',num:'1.0.228',checksum:'9'.repeat(64),created_at:'2025-09-27T16:51:35.265429Z',
      crate_size:83652,yanked:false,repository:'https://github.com/serde-rs/serde'}};
  });
  assert.equal(result.status,'ok');
  assert.equal(result.artifact_metadata.artifacts[0].filename,'serde-1.0.228.crate');
  assert.equal(result.artifact_metadata.artifacts[0].artifact_type,'crate');
  assert.equal(result.artifact_metadata.artifacts[0].archive_url,
    'https://crates.io/api/v1/crates/serde/1.0.228/download');
  assert.equal(result.artifact_metadata.artifacts[0].uploaded_at,'2025-09-27T16:51:35.265429Z');
  assert.equal(result.artifact_metadata.artifacts[0].archive_size_bytes,83652);
  assert.deepEqual(result.artifact_metadata.artifacts[0].declared_digests,[
    {algorithm:'sha256',encoding:'hex',value:'9'.repeat(64),registry_field:'version.checksum'},
  ]);
  assert.equal(result.artifact_metadata.archive_bytes_fetched,false);
  assert.equal(result.artifact_metadata.source_repository_binding,'not_verified');
});

test('keeps missing or malformed optional artifact metadata explicit',async()=>{
  const result=await getPackageMetadata({ecosystem:'npm',name:'fixture',version:'1.2.3',include_artifact_metadata:true},async()=>({
    name:'fixture',version:'1.2.3',dist:{integrity:'sha512-not-a-digest',shasum:'not-a-sha1',tarball:'https://example.invalid/package.tgz'},
  }));
  assert.equal(result.status,'partial');
  assert.equal(result.artifact_metadata.status,'partial');
  assert.deepEqual(result.artifact_metadata.artifacts[0].declared_digests,[]);
  assert.equal(result.artifact_metadata.artifacts[0].archive_url,null);
  assert.equal(result.artifact_metadata.archive_bytes_fetched,false);
});

test('rejects URL-like input, version aliases and upstream identity mismatches',async()=>{
  let calls=0;
  const fetcher=async()=>{calls++;return {name:'other',version:'1.2.3'};};
  for(const args of [
    {ecosystem:'npm',name:'https://example.org/fixture',version:'1.2.3'},
    {ecosystem:'pypi',name:'fixture',version:'1/2'},
    {ecosystem:'npm',name:'fixture',version:'latest'},
    {ecosystem:'crates.io',name:'fixture',version:'1.0.0?key=test'},
    {ecosystem:'npm',name:'fixture',version:'1.0.0',include_artifact_metadata:'yes'},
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
