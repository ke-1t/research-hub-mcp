import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {ReaderError, queryOsvVersion} from '../network.mjs';
import {searchPackageAdvisories} from '../osv.mjs';

const npm={ecosystem:'npm',name:'cross-spawn',version:'7.0.4'};
const queryPage=JSON.parse(readFileSync(new URL('./fixtures/osv-query-page.json',import.meta.url),'utf8'));
const emptyPage=JSON.parse(readFileSync(new URL('./fixtures/osv-query-empty.json',import.meta.url),'utf8'));
const tokenOnlyPage=JSON.parse(readFileSync(new URL('./fixtures/osv-query-token-only.json',import.meta.url),'utf8'));
const batch=page=>({results:[page]});
const binding=coordinates=>createHash('sha256').update(JSON.stringify([
  coordinates.ecosystem,coordinates.name,coordinates.version,
])).digest('hex');

test('projects one exact npm OSV page to safe advisory IDs, dates and origin links',async()=>{
  let calls=0;
  const result=await searchPackageAdvisories(npm,async(input,{signal})=>{
    calls++;
    assert.deepEqual(input,npm);
    assert.ok(signal instanceof AbortSignal);
    return queryPage;
  });
  assert.equal(calls,1);
  assert.equal(result.status,'partial');
  assert.equal(result.provider,'OSV.dev');
  assert.equal(result.source_url,'https://api.osv.dev/v1/querybatch');
  assert.equal(result.coverage,'one_osv_query_page');
  assert.equal(result.safety_verdict,'not_provided');
  assert.equal(result.page_size,3);
  assert.equal(result.returned_count,3);
  assert.equal(result.omitted_count,0);
  assert.equal(result.has_more,true);
  assert.equal(result.next_page_token,`osv1.${binding(npm)}.page-token-2`);
  assert.deepEqual(result.advisories,[
    {advisory_id:'GHSA-8v27-2fg9-7q9j',modified_at:'2025-02-03T04:05:06Z',
      origin_url:'https://osv.dev/vulnerability/GHSA-8v27-2fg9-7q9j'},
    {advisory_id:'PYSEC-2024-37',modified_at:'2025-02-04T04:05:06.123456Z',
      origin_url:'https://osv.dev/vulnerability/PYSEC-2024-37'},
    {advisory_id:'RUSTSEC-2024-0001',modified_at:'2025-02-05T04:05:06Z',
      origin_url:'https://osv.dev/vulnerability/RUSTSEC-2024-0001'},
  ]);
  assert.doesNotMatch(JSON.stringify(result),/Synthetic fixture summary|Synthetic fixture details|database_specific|affected/);
  assert.ok(result.next_page_token.length<=4096);
});

test('keeps a 434-candidate result count scoped to the single returned page',async()=>{
  const vulns=Array.from({length:434},(_,index)=>({
    id:`SYNTHETIC-${String(index+1).padStart(4,'0')}`,modified:'2026-12-07T11:53:47Z',
  }));
  const result=await searchPackageAdvisories({ecosystem:'pypi',name:'tensorflow',version:'2.6.0'},async()=>batch({vulns}));
  assert.equal(result.status,'ok');
  assert.equal(result.coverage,'one_osv_query_page');
  assert.equal(result.page_size,434);
  assert.equal(result.returned_count,434);
  assert.equal(result.omitted_count,0);
  assert.equal(result.has_more,false);
});

test('keeps candidate counts page-scoped across a continuation boundary',async()=>{
  const shared={id:'SYNTHETIC-BOUNDARY-0001',modified:'2026-12-07T11:53:47Z'};
  const first=await searchPackageAdvisories(npm,async input=>{
    assert.deepEqual(input,npm);
    return batch({vulns:[shared,{id:'SYNTHETIC-BOUNDARY-0002',modified:shared.modified}],next_page_token:'page-two'});
  });
  const second=await searchPackageAdvisories({...npm,page_token:first.next_page_token},async input=>{
    assert.equal(input.page_token,'page-two');
    return batch({vulns:[shared,{id:'SYNTHETIC-BOUNDARY-0003',modified:shared.modified}]});
  });
  assert.equal(first.status,'partial');
  assert.equal(first.coverage,'one_osv_query_page');
  assert.equal(first.returned_count,2);
  assert.equal(first.has_more,true);
  assert.equal(second.status,'ok');
  assert.equal(second.coverage,'one_osv_query_page');
  assert.equal(second.page_size,2);
  assert.equal(second.returned_count,2);
  assert.equal(second.duplicate_count,0);
});

test('continues a package-bound page token and accepts an empty token-only OSV page',async()=>{
  const first=await searchPackageAdvisories(npm,async()=>queryPage);
  let rawToken;
  const second=await searchPackageAdvisories({...npm,page_token:first.next_page_token},async(input)=>{
    rawToken=input.page_token;
    return tokenOnlyPage;
  });
  assert.equal(rawToken,'page-token-2');
  assert.equal(second.status,'partial');
  assert.deepEqual(second.advisories,[]);
  assert.equal(second.page_size,0);
  assert.equal(second.has_more,true);
  assert.equal(second.next_page_token,`osv1.${binding(npm)}.page-token-3`);

  const third=await searchPackageAdvisories({...npm,page_token:second.next_page_token},async(input)=>{
    assert.equal(input.page_token,'page-token-3');
    return batch({vulns:[{id:'CVE-2025-12345',modified:'2025-06-07T08:09:10Z'}]});
  });
  assert.equal(third.status,'ok');
  assert.equal(third.has_more,false);
  assert.equal(third.next_page_token,null);
  assert.deepEqual(third.advisories,[{advisory_id:'CVE-2025-12345',modified_at:'2025-06-07T08:09:10Z',
    origin_url:'https://osv.dev/vulnerability/CVE-2025-12345'}]);
});

test('treats a complete empty object as empty, never as a safety verdict',async()=>{
  const result=await searchPackageAdvisories({ecosystem:'crates.io',name:'semver',version:'1.0.27'},async()=>emptyPage);
  assert.equal(result.status,'empty');
  assert.deepEqual(result.advisories,[]);
  assert.equal(result.page_size,0);
  assert.equal(result.safety_verdict,'not_provided');
  assert.equal(result.truncated,false);
});

test('reports malformed and duplicate rows as partial with exact omission counts',async()=>{
  const result=await searchPackageAdvisories(npm,async()=>batch({vulns:[
    {id:'GHSA-8v27-2fg9-7q9j',modified:'2025-02-03T04:05:06Z'},
    {id:'GHSA-8v27-2fg9-7q9j',modified:'2025-02-03T04:05:06Z'},
    {id:'not an advisory id',modified:'2025-02-03T04:05:06Z'},
    {id:'CVE-2025-12345',modified:'invalid'},
  ]}));
  assert.equal(result.status,'partial');
  assert.equal(result.returned_count,1);
  assert.equal(result.invalid_count,2);
  assert.equal(result.duplicate_count,1);
  assert.equal(result.omitted_count,3);
  assert.equal(result.truncated,true);
});

test('rejects invalid package coordinates and page tokens before querying',async()=>{
  let calls=0;
  const query=async()=>{calls++;return emptyPage;};
  for(const input of [
    {ecosystem:'private',name:'fixture',version:'1.0.0'},
    {ecosystem:'npm',name:'https://example.invalid/pkg',version:'1.0.0'},
    {ecosystem:'pypi',name:'fixture',version:'latest'},
  ]) await assert.rejects(searchPackageAdvisories(input,query),{kind:'invalid_input'});
  const validPageToken=`osv1.${binding(npm)}.page-token-2`;
  await assert.rejects(searchPackageAdvisories({...npm,page_token:'page-token-2'},query),{kind:'invalid_cursor'});
  await assert.rejects(searchPackageAdvisories({...npm,name:'another-package',page_token:validPageToken},query),
    {kind:'invalid_cursor'});
  assert.equal(calls,0);
});

test('rejects unexpected page shapes and invalid upstream continuation tokens',async()=>{
  await assert.rejects(searchPackageAdvisories(npm,async()=>batch({vulns:{}})),{kind:'invalid_upstream_response'});
  await assert.rejects(searchPackageAdvisories(npm,async()=>batch({unexpected:true})),{kind:'invalid_upstream_response'});
  await assert.rejects(searchPackageAdvisories(npm,async()=>batch({vulns:[],next_page_token:'bad token'})),
    {kind:'invalid_upstream_response'});
  const first=await searchPackageAdvisories(npm,async()=>batch({vulns:[],next_page_token:'same-token'}));
  await assert.rejects(searchPackageAdvisories({...npm,page_token:first.next_page_token},async()=>
    batch({vulns:[],next_page_token:'same-token'})),
    {kind:'invalid_upstream_response'});
});

test('requires exactly one result for the single package submitted to OSV',async()=>{
  for(const data of [{},{results:[]},{results:[{},{}]},{results:[null]}]){
    await assert.rejects(searchPackageAdvisories(npm,async()=>data),{kind:'invalid_upstream_response'});
  }
});

test('preserves typed upstream errors, including the explicit 1 MiB response cap',async()=>{
  for(const [kind,status] of [['not_found',404],['upstream_denied',403],['rate_limited',429],
    ['timeout',undefined],['response_too_large',undefined],['invalid_upstream_response',undefined]]){
    await assert.rejects(searchPackageAdvisories(npm,async()=>{throw new ReaderError(kind,'fixture',status);}),
      error=>error.kind===kind&&error.upstreamStatus===status);
  }
  await assert.rejects(queryOsvVersion({ecosystem:'unsupported',name:'x',version:'1.0.0'}),{kind:'invalid_input'});
});
