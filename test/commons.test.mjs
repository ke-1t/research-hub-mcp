import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ReaderError} from '../network.mjs';
import {readWikimediaCommonsFile} from '../commons.mjs';

const userAgent='ResearchHubMCP-Commons/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const metadata=(overrides={})=>({
  ImageDescription:{value:'<p>A synthetic geometric emblem.</p>'},
  Artist:{value:'<a href="https://commons.wikimedia.org/wiki/User:Example">Example author</a>'},
  Credit:{value:'Example archive'},
  LicenseShortName:{value:'Creative Commons Attribution-Share Alike 4.0 International'},
  LicenseUrl:{value:'<a href="https://creativecommons.org/licenses/by-sa/4.0/">license</a>'},
  UsageTerms:{value:'CC BY-SA 4.0'},AttributionRequired:{value:'true'},Copyrighted:{value:'true'},
  Restrictions:{value:[]},
  ...overrides,
});
const image=(overrides={})=>({timestamp:'2026-11-20T12:30:00Z',mime:'image/svg+xml',size:209,
  extmetadata:metadata(),url:'https://upload.wikimedia.org/private-fixture.svg',
  thumburl:'https://upload.wikimedia.org/private-fixture-thumb.svg',user:'private-uploader-fixture',
  metadata:{Secret:{value:'must not escape'}},...overrides});
const page=(overrides={})=>({pageid:6001,ns:6,title:'File:Example.svg',
  revisions:[{revid:987654,timestamp:'2026-11-21T03:04:05Z'}],imageinfo:[image()],...overrides});
const response=(file=page())=>({batchcomplete:true,query:{pages:[file]}});

test('reads one exact Commons file through the fixed metadata-only Action API',async()=>{
  const result=await readWikimediaCommonsFile({title:'file:example.svg'},async(url,options)=>{
    assert.equal(url.protocol,'https:');
    assert.equal(url.hostname,'commons.wikimedia.org');
    assert.equal(url.pathname,'/w/api.php');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      action:'query',titles:'File:Example.svg',prop:'imageinfo|revisions',rvprop:'ids|timestamp',rvlimit:'1',
      iiprop:'timestamp|mime|size|extmetadata',iilimit:'1',
      iiextmetadatafilter:'Artist|Credit|Attribution|LicenseShortName|LicenseUrl|UsageTerms|AttributionRequired|Copyrighted|Restrictions',
      iiextmetadatalanguage:'en',format:'json',formatversion:'2',errorformat:'raw',
    });
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.userAgent,userAgent);
    return response();
  });

  assert.equal(result.provider,'wikimedia_commons');
  assert.equal(result.status,'ok');
  assert.equal(result.coverage,'one_exact_file');
  assert.deepEqual(result.file,{title:'File:Example.svg',page_id:6001,
    source_url:'https://commons.wikimedia.org/wiki/File%3AExample.svg'});
  assert.deepEqual(result.page_revision,{id:987654,timestamp:'2026-11-21T03:04:05Z',
    source_url:'https://commons.wikimedia.org/w/index.php?oldid=987654'});
  assert.equal(result.file_version_uploaded_at,'2026-11-20T12:30:00Z');
  assert.notEqual(result.file_version_uploaded_at,result.page_revision.timestamp);
  assert.deepEqual(result.media,{mime_type:'image/svg+xml',size_bytes:209});
  assert.equal(Object.hasOwn(result,'description'),false);
  assert.deepEqual(result.license,{source:'commons_extmetadata',assessment:'observed_only',
    short_name:'Creative Commons Attribution-Share Alike 4.0 International',usage_terms:'CC BY-SA 4.0',
    url:'https://creativecommons.org/licenses/by-sa/4.0/',copyrighted:true});
  assert.deepEqual(result.attribution,{required:true,method:'artist_credit',custom_text:null,
    artist:'Example author',credit:'Example archive'});
  assert.deepEqual(result.restrictions,[]);
  assert.ok(Number.isFinite(Date.parse(result.retrieved_at)));
  for(const omitted of ['upload.wikimedia.org','private-uploader-fixture','must not escape','thumburl','url:']){
    assert.equal(JSON.stringify(result).includes(omitted),false);
  }
});

test('keeps missing file-specific licensing and attribution unknown',async()=>{
  const result=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:{ImageDescription:{value:'<p>Short description</p>'}},
  })]})));
  assert.equal(result.status,'partial');
  assert.deepEqual(result.license,{source:'commons_extmetadata',assessment:'observed_only',
    short_name:null,usage_terms:null,url:null,copyrighted:null});
  assert.deepEqual(result.attribution,{required:null,method:'unavailable',custom_text:null,artist:null,credit:null});
  assert.equal(result.restrictions,null);
  assert.deepEqual(result.missing_fields,['license.short_name','license.url','attribution.required']);
  assert.deepEqual(result.truncated_fields,[]);
});

test('uses a supplied custom attribution instead of the Artist and Credit fields',async()=>{
  const result=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:metadata({Attribution:{value:'<p>Display this complete attribution.</p>'},
      Artist:{value:'This field is superseded.'},Credit:{value:'This field is superseded too.'}}),
  })]})));
  assert.equal(result.status,'ok');
  assert.deepEqual(result.attribution,{required:true,method:'custom',custom_text:'Display this complete attribution.',
    artist:null,credit:null});
});

test('retains file-specific restrictions as separate from license metadata',async()=>{
  const result=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:metadata({Restrictions:{value:['insignia','personality']}}),
  })]})));
  assert.equal(result.status,'ok');
  assert.deepEqual(result.restrictions,['insignia','personality']);
  const delimited=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:metadata({Restrictions:{value:'personality|trademarked'}}),
  })]})));
  assert.deepEqual(delimited.restrictions,['personality','trademarked']);

  const emptyValue=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:metadata({Restrictions:{value:''}}),
  })]})));
  assert.equal(emptyValue.restrictions,null);
});

test('preserves a file-specific license label without applying a license allowlist',async()=>{
  const result=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:metadata({LicenseShortName:{value:'Provider supplied license label'},
      LicenseUrl:{value:'https://licenses.example.org/file/42'}}),
  })]})));
  assert.equal(result.status,'ok');
  assert.equal(result.license.short_name,'Provider supplied license label');
  assert.equal(result.license.url,'https://licenses.example.org/file/42');
  const fromHtml=async url=>readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:metadata({LicenseUrl:{value:'<a href="'+url+'">License</a>'}}),
  })]})));
  assert.equal((await fromHtml('http://creativecommons.org/licenses/by-sa/3.0/')).license.url,
    'https://creativecommons.org/licenses/by-sa/3.0/');
  const unrecognized=await fromHtml('http://creativecommons.org.example.invalid/licenses/by-sa/3.0/');
  assert.equal(unrecognized.license.url,null);
  assert.equal(unrecognized.status,'partial');
});

test('returns bounded plain-text metadata and marks truncation partial',async()=>{
  const result=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[image({
    extmetadata:metadata({Artist:{value:`<p>${'D'.repeat(1200)}</p><script>token=fixture</script>`}}),
  })]})));
  assert.equal(result.status,'partial');
  assert.equal(result.attribution.artist.length,1000);
  assert.equal(result.attribution.artist.includes('token=fixture'),false);
  assert.deepEqual(result.missing_fields,[]);
  assert.deepEqual(result.truncated_fields,['attribution.artist']);
});

test('records a missing file and sanitized API or HTTP denials',async()=>{
  const missing=await readWikimediaCommonsFile({title:'File:Absent.svg'},async()=>({
    query:{pages:[{pageid:0,ns:6,title:'File:Absent.svg',missing:true}]},
  }));
  assert.equal(missing.status,'error');
  assert.deepEqual(missing.error,{kind:'not_found',message:'Wikimedia Commons did not find this file.'});

  const apiDenied=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>({
    errors:[{code:'readapidenied',params:['private upstream denial detail']}],
  }));
  assert.equal(apiDenied.status,'error');
  assert.equal(apiDenied.error.kind,'upstream_denied');
  assert.equal(JSON.stringify(apiDenied).includes('private upstream denial detail'),false);

  const apiLimited=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>({
    errors:[{code:'maxlag',params:['private upstream limit detail']}],
  }));
  assert.equal(apiLimited.error.kind,'rate_limited');
  assert.equal(JSON.stringify(apiLimited).includes('private upstream limit detail'),false);

  const httpDenied=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>{
    throw new ReaderError('upstream_denied','raw denial body',403);
  });
  assert.deepEqual(httpDenied.error,{kind:'upstream_denied',
    message:'Wikimedia Commons denied this request.',upstream_status:403});
  assert.equal(JSON.stringify(httpDenied).includes('raw denial body'),false);
});

test('rejects non-file selectors before a request and distinguishes identity changes',async()=>{
  let calls=0;
  const json=async()=>{calls++;return response();};
  for(const title of ['Example.svg','File:','File:api_key=fixture-only-value','File:bad\ntitle','File:First.svg|File:Other.svg']){
    const result=await readWikimediaCommonsFile({title},json);
    assert.equal(result.error.kind,'invalid_input');
  }
  assert.equal(calls,0);

  const mismatch=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({title:'File:Other.svg'})));
  assert.equal(mismatch.status,'error');
  assert.equal(mismatch.error.kind,'identity_mismatch');
});

test('rejects malformed page and revision provenance',async()=>{
  const malformedRevision=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({
    revisions:[{revid:987654,timestamp:'2026-02-30T03:04:05Z'}],
  })));
  assert.equal(malformedRevision.status,'error');
  assert.equal(malformedRevision.error.kind,'invalid_upstream_response');

  const malformedMetadata=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>response(page({imageinfo:[
    image({extmetadata:{Artist:'unexpected provider shape'}}),
  ]})));
  assert.equal(malformedMetadata.status,'error');
  assert.equal(malformedMetadata.error.kind,'invalid_upstream_response');
});

test('records a provider rate limit without retrying',async()=>{
  let calls=0;
  const result=await readWikimediaCommonsFile({title:'File:Example.svg'},async()=>{
    calls++;
    throw new ReaderError('rate_limited','rate limit detail',429);
  });
  assert.equal(result.status,'error');
  assert.equal(result.error.kind,'rate_limited');
  assert.equal(result.error.upstream_status,429);
  assert.equal(calls,1);
});
