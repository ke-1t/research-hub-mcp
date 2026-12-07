import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {getPackageMetadata} from '../packages.mjs';
import {ReaderError} from '../network.mjs';

const name='fixture',version='1.2.3',filename='fixture-1.2.3.tgz';
const bytes=Buffer.from('Synthetic archive bytes.');
const expected=createHash('sha512').update(bytes).digest('base64');
const archive='https://registry.npmjs.org/fixture/-/'+filename;
const metadata=dist=>({name,version,dist:{tarball:archive,integrity:'sha512-'+expected,...dist}});
const input={ecosystem:'npm',name,version,verify_artifact_filename:filename};
const never=async()=>assert.fail('No archive request is allowed for this observation');

test('compares real fixture bytes with the registry declaration only on opt-in',async()=>{
  const calls=[];
  const read=async(url,options)=>{
    calls.push(url.href);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.accept,'application/octet-stream');
    return {status:200,body:bytes};
  };
  const result=await getPackageMetadata(input,async()=>metadata(),read);
  assert.deepEqual(calls,[archive]);
  assert.equal(result.status,'ok');
  assert.equal(result.artifact_metadata.archive_bytes_fetched,true);
  assert.equal(result.artifact_metadata.source_repository_binding,'not_verified');
  assert.equal(result.artifact_verification.status,'match');
  assert.equal(result.artifact_verification.expected_digest.value,expected);
  assert.equal(result.artifact_verification.observed_digest.value,expected);
  assert.equal(result.artifact_verification.byte_count,bytes.length);
  assert.doesNotMatch(JSON.stringify(result),/Synthetic archive bytes/);
  assert.equal((await getPackageMetadata({ecosystem:'npm',name,version},async()=>metadata(),never)).artifact_verification,undefined);
});

test('keeps metadata on hash mismatch, upstream failure and forbidden redirects',async()=>{
  const mismatch=await getPackageMetadata(input,async()=>metadata(),async()=>({status:200,body:Buffer.from('Different')}));
  assert.equal(mismatch.status,'partial');
  assert.equal(mismatch.artifact_verification.status,'mismatch');
  assert.equal(mismatch.artifact_verification.archive_bytes_fetched,true);
  const error=await getPackageMetadata(input,async()=>metadata(),async()=>{throw new ReaderError('rate_limited','Limited',429);});
  assert.equal(error.status,'partial');
  assert.equal(error.artifact_metadata.artifacts[0].filename,filename);
  assert.deepEqual(error.artifact_verification.error,{kind:'rate_limited',upstream_status:429});
  let redirects=0;
  const redirect=await getPackageMetadata(input,async()=>metadata(),async()=>{
    redirects++;
    return {status:302,location:'https://test.invalid/never'};
  });
  assert.equal(redirects,1);
  assert.equal(redirect.artifact_verification.error.kind,'invalid_upstream_response');
  assert.equal(redirect.artifact_verification.archive_bytes_fetched,false);
});

test('keeps missing, unsafe, weak and conflicting declarations from fetching bytes',async()=>{
  await assert.rejects(getPackageMetadata({...input,verify_artifact_filename:'../'+filename},never,never),{kind:'invalid_input'});
  const missing=await getPackageMetadata({...input,verify_artifact_filename:'missing.tgz'},async()=>metadata(),never);
  assert.equal(missing.artifact_verification.reason,'file_not_listed');
  const unsigned=await getPackageMetadata(input,async()=>metadata({integrity:undefined,shasum:'a'.repeat(40)}),never);
  assert.equal(unsigned.artifact_verification.reason,'strong_digest_unavailable');
  const conflict=await getPackageMetadata(input,async()=>metadata({integrity:'sha512-'+expected+' sha512-'+Buffer.alloc(64,5).toString('base64')}),never);
  assert.equal(conflict.artifact_verification.reason,'conflicting_declared_digests');
  const wrongHost=await getPackageMetadata(input,async()=>metadata({tarball:'https://test.invalid/'+filename}),never);
  assert.equal(wrongHost.artifact_verification.status,'unavailable');
});

test('binds a public crate to the fixed official CDN and verifies PyPI file size',async()=>{
  const checksum=createHash('sha256').update(bytes).digest('hex');
  const result=await getPackageMetadata({ecosystem:'crates.io',name,version,verify_artifact_filename:'fixture-1.2.3.crate'},
    async()=>({version:{crate:name,num:version,checksum,crate_size:bytes.length}}),async url=>{
      assert.equal(url.href,'https://static.crates.io/crates/fixture/fixture-1.2.3.crate');
      return {status:200,body:bytes};
    });
  assert.equal(result.artifact_verification.status,'match');
  assert.equal(result.artifact_verification.declared_size_matches,true);
  const wheel='fixture-1.2.3-py3-none-any.whl';
  const py=await getPackageMetadata({ecosystem:'pypi',name,version,verify_artifact_filename:wheel},
    async()=>({info:{name,version},urls:[{filename:wheel,url:'https://files.pythonhosted.org/packages/wheel/'+wheel,
      digests:{sha256:checksum},size:bytes.length+1}]}),async url=>{
      assert.equal(url.hostname,'files.pythonhosted.org');
      return {status:200,body:bytes};
    });
  assert.equal(py.artifact_verification.status,'mismatch');
  assert.equal(py.artifact_verification.declared_size_matches,false);
});

test('PyPI verification checks exact files beyond the displayed list cap and rejects duplicates',async()=>{
  const wheel='fixture-late.whl';
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const selected={filename:wheel,url:'https://files.pythonhosted.org/packages/file/'+wheel,
    size:bytes.length,digests:{sha256}};
  const other=Array.from({length:20},(_,index)=>({filename:'fixture-'+index+'.whl'}));
  const args={ecosystem:'pypi',name,version,verify_artifact_filename:wheel};
  const result=await getPackageMetadata(args,async()=>({info:{name,version},urls:[...other,selected]}),
    async()=>({status:200,body:bytes}));
  assert.equal(result.status,'partial');
  assert.equal(result.artifact_metadata.truncated,true);
  assert.equal(result.artifact_verification.status,'match');
  const duplicate=await getPackageMetadata(args,async()=>({info:{name,version},urls:[selected,...other,selected]}),never);
  assert.equal(duplicate.artifact_verification.reason,'ambiguous_file');
});

test('npm verification inspects stronger or conflicting digests beyond the displayed metadata limit',async()=>{
  const weaker='sha256-'+createHash('sha256').update(bytes).digest('base64');
  const prefix=Array(8).fill(weaker).join(' ');
  const result=await getPackageMetadata(input,async()=>metadata({integrity:prefix+' sha512-'+expected}),
    async()=>({status:200,body:bytes}));
  assert.equal(result.artifact_metadata.artifacts[0].declared_digests.length,8);
  assert.equal(result.artifact_verification.expected_digest.algorithm,'sha512');
  assert.equal(result.artifact_verification.status,'match');
  const invalid=await getPackageMetadata(input,async()=>metadata({
    integrity:prefix+' sha512-'+expected+' sha512-'+Buffer.alloc(64,5).toString('base64'),
  }),never);
  assert.equal(invalid.artifact_verification.reason,'conflicting_declared_digests');
});
