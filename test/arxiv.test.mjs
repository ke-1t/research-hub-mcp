import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPaperClient } from '../papers.mjs';
import { ReaderError } from '../network.mjs';

const entry=(id,updated,doi)=>[
  '<entry><id>http://arxiv.org/abs/'+id+'</id><title>Synthetic preprint</title>',
  '<author><name>Example Author</name></author>',
  '<published>2026-01-01T00:00:00Z</published><updated>'+updated+'</updated>',
  '<summary>Exclude this abstract.</summary>',
  doi?'<arxiv:doi>'+doi+'</arxiv:doi>':'','</entry>',
].join('');
const page=(total,start,items,size=2)=>({status:200,type:'application/atom+xml; charset=utf-8',body:Buffer.from([
  '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:os="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom">',
  '<os:totalResults>'+total+'</os:totalResults><os:startIndex>'+start+'</os:startIndex><os:itemsPerPage>'+size+'</os:itemsPerPage>',
  ...items,'</feed>',
].join(''))});
const first=entry('2601.12345v1','2026-01-01T00:00:00Z');
const second=entry('2601.12345v2','2026-01-02T00:00:00Z','10.1234/synthetic');
const reader=bytes=>createPaperClient({bytes,arxivEnabled:true,intervals:{europe_pmc:0,crossref:0,arxiv:0}});

test('arXiv lookup preserves exact versions, DOI, and publication and update timestamps',async()=>{
  const c=reader(async url=>{
    assert.equal(url.origin,'https://export.arxiv.org');
    assert.match(url.searchParams.get('id_list'),/^2601\.12345(?:v[12])?$/);
    return page(1,0,[second],1);
  });
  const v=await c.getPaper({id:'arxiv:2601.12345v2'});
  assert.equal(v.record.ids.arxiv,'2601.12345');
  assert.equal(v.record.ids.doi,'10.1234/synthetic');
  assert.equal(v.record.arxiv_versioned_id,'2601.12345v2');
  assert.deepEqual(v.record.publication_dates,[{kind:'published',value:'2026-01-01T00:00:00Z'},
    {kind:'updated',value:'2026-01-02T00:00:00Z'}]);
  assert.ok(!JSON.stringify(v).includes('Exclude this abstract'));
  assert.equal((await c.getPaper({id:'2601.12345v1'})).error.kind,'identity_mismatch');
  assert.equal((await c.getPaper({id:'2601.12345'})).record.arxiv_version,2);
  const missing=reader(async()=>page(1,0,[first.replace(/<published>.*?<\/updated>/,'')],1));
  const {record}=await missing.getPaper({id:'2601.12345v1'});
  assert.deepEqual(record.publication_dates,[]);
  assert.ok(record.missing_fields.includes('publication_dates'));
});

test('arXiv groups versions and distinguishes continuation, short pages and zero results',async()=>{
  const c=reader(async url=>{
    assert.equal(url.searchParams.get('search_query'),'ti:"synthetic"');
    const start=Number(url.searchParams.get('start'));
    return start===0?page(4,0,[first,second]):start===2?page(4,2,[entry('2601.54321v1','2026-01-01T00:00:00Z')]):page(0,start,[]);
  });
  const start=await c.searchPapers({query:'synthetic',source:'arxiv',limit:2});
  assert.equal(start.sources[0].next_start,2);
  assert.equal(start.groups.length,1);
  assert.deepEqual(start.groups[0].records.map(r=>r.arxiv_version),[1,2]);
  assert.equal(start.groups[0].records[0].ids.doi,null);
  const partial=await c.searchPapers({query:'synthetic',source:'arxiv',arxiv_start:2,limit:2});
  assert.equal(partial.status,'partial');
  assert.equal(partial.sources[0].omitted_count,1);
  assert.equal(partial.sources[0].next_start,null);
  assert.equal((await c.searchPapers({query:'synthetic',source:'arxiv',arxiv_start:4,limit:2})).status,'empty');
});

test('arXiv opt-in and embedded Atom errors remain distinct from empty results',async()=>{
  const disabled=createPaperClient({arxivEnabled:false,bytes:async()=>assert.fail('Unexpected provider call')});
  assert.equal((await disabled.getPaper({id:'2601.12345'})).error.kind,'not_configured');
  assert.equal((await disabled.searchPapers({query:'synthetic',arxiv_start:2})).error.kind,'invalid_input');
  const errored=reader(async()=>page(1,0,['<entry><id>https://arxiv.org/api/errors#synthetic</id></entry>']));
  assert.equal((await errored.searchPapers({query:'synthetic',source:'arxiv'})).error.kind,'upstream_error');
  let calls=0;
  const limited=reader(async()=>{
    calls++;
    const error=new ReaderError('rate_limited','Source rate limited the request.',429);
    error.retryAfter='10';
    throw error;
  });
  const result=await limited.searchPapers({query:'synthetic',source:'arxiv'});
  assert.equal(result.status,'error');
  assert.equal(result.error.kind,'rate_limited');
  assert.equal(result.error.upstream_status,429);
  assert.equal((await limited.getPaper({id:'2601.12345'})).error.kind,'rate_limited');
  assert.equal(calls,1);
});

test('arXiv leaves a full interval after a slow request finishes',async()=>{
  let finished;
  let nextStarted;
  const interval=30;
  const c=createPaperClient({
    arxivEnabled:true,intervals:{crossref:0,europe_pmc:0,arxiv:interval},
    bytes:async url=>{
      if(url.searchParams.has('search_query')){
        await delay(60);
        finished=performance.now();
        return page(0,0,[],1);
      }
      nextStarted=performance.now();
      return page(1,0,[first],1);
    },
  });
  const [search,lookup]=await Promise.all([
    c.searchPapers({query:'synthetic',source:'arxiv',limit:1}),
    c.getPaper({id:'2601.12345v1'}),
  ]);
  assert.equal(search.status,'empty');
  assert.equal(lookup.status,'ok');
  assert.ok(nextStarted-finished>=interval);
});
