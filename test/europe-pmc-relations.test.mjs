import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderError } from '../network.mjs';
import { readEuropePmcRelations } from '../europe-pmc-relations.mjs';

const reference = {
  source:'MED',id:'12997511',citationType:'JOURNAL ARTICLE',
  title:'On the desoxypentose nucleic acids from several microorganisms.',
  authorString:'Zamenhof S, Brawerman G, Chargaff E.',journalAbbreviation:'Biochim Biophys Acta',
  issue:'4',pubYear:1952,volume:'9',pageInfo:'402-405',citedOrder:1,doi:'10.1000/example',
  reference:'Do not expose raw reference text.',abstractText:'Do not expose article text.',
  fullTextUrlList:{fullTextUrl:[{url:'https://example.org/full-text'}]},
};
const response = (kind, items, hitCount=items.length, id='13054692') => ({
  version:'6.9',hitCount,request:{source:'MED',id,pageSize:8},
  [kind === 'references' ? 'referenceList' : 'citationList']:{
    [kind === 'references' ? 'reference' : 'citation']:items,
  },
});

test('reads one bounded references page and maps bibliographic fields and links only',async()=>{
  const controller=new AbortController();
  let calls=0;
  const result=await readEuropePmcRelations({source:'MED',id:'13054692',kind:'references',limit:8,
    signal:controller.signal},async(url,options)=>{
    calls++;
    assert.equal(url.origin,'https://www.ebi.ac.uk');
    assert.equal(url.pathname,'/europepmc/webservices/rest/MED/13054692/references');
    assert.deepEqual(Object.fromEntries(url.searchParams),{format:'json',page:'1',pageSize:'8'});
    assert.equal(options.signal,controller.signal);
    return response('references',[reference],5);
  });
  assert.equal(calls,1);
  assert.equal(result.status,'partial');
  assert.equal(result.provider,'europe_pmc');
  assert.equal(result.relation,'references');
  assert.deepEqual(result.target,{source:'MED',id:'13054692',source_url:'https://europepmc.org/article/MED/13054692'});
  assert.equal(result.total,5);
  assert.equal(result.returned_count,1);
  assert.equal(result.truncated,true);
  assert.ok(!('page' in result));
  assert.deepEqual(result.items[0],{
    source:'MED',id:'12997511',source_url:'https://europepmc.org/article/MED/12997511',
    doi:'10.1000/example',title:reference.title,authors:'Zamenhof S, Brawerman G, Chargaff E.',
    journal:'Biochim Biophys Acta',year:1952,volume:'9',issue:'4',pages:'402-405',
    citation_type:'JOURNAL ARTICLE',missing_fields:[],cited_order:1,
  });
  assert.ok(Date.parse(result.retrieved_at));
  assert.doesNotMatch(JSON.stringify(result),/raw reference text|article text|full-text|example\.org/);
});

test('reads citations and keeps a genuine zero result distinct from missing',async()=>{
  let calls=0;
  const citations=await readEuropePmcRelations({source:'MED',id:'13054692',kind:'citations',limit:8},async url=>{
    calls++;
    assert.equal(url.pathname,'/europepmc/webservices/rest/MED/13054692/citations');
    return response('citations',[{source:'PPR',id:'PPR1349572',title:'A public preprint',
      authorString:'Example A.',journalAbbreviation:'Example Journal',citationType:'PREPRINT',
      pubYear:2026,citedByCount:0}],1);
  });
  assert.equal(calls,1);
  assert.equal(citations.status,'ok');
  assert.equal(citations.items[0].source_url,'https://europepmc.org/article/PPR/PPR1349572');
  assert.equal(citations.items[0].cited_by_count,0);
  assert.equal(citations.items[0].cited_order,undefined);

  const empty=await readEuropePmcRelations({source:'MED',id:'42841199',kind:'citations'},async()=>
    response('citations',[],0,'42841199'));
  assert.equal(empty.status,'empty');
  assert.equal(empty.total,0);
  assert.deepEqual(empty.items,[]);
  assert.equal(empty.error,undefined);
});

test('reports absent records, access denial and throttling with their provider status',async()=>{
  for(const [error,kind,status] of [
    [new ReaderError('not_found','Missing.',404),'not_found',404],
    [new ReaderError('upstream_denied','Denied.',403),'upstream_denied',403],
    [new ReaderError('rate_limited','Slow down.',429),'rate_limited',429],
  ]){
    let calls=0;
    const result=await readEuropePmcRelations({source:'MED',id:'13054692',kind:'references'},async()=>{
      calls++;
      throw error;
    });
    assert.equal(calls,1);
    assert.equal(result.status,'error');
    assert.equal(result.error.kind,kind);
    assert.equal(result.error.upstream_status,status);
  }
});

test('rejects malformed, inconsistent and identity-mismatched provider responses',async()=>{
  for(const body of [
    {hitCount:1,referenceList:{reference:[]}},
    {hitCount:0,referenceList:{reference:[reference]}},
    {hitCount:9,referenceList:{reference:Array(9).fill(reference)}},
    {hitCount:1,referenceList:{reference:[reference]},request:{source:'MED',id:'999'}},
  ]){
    const result=await readEuropePmcRelations({source:'MED',id:'13054692',kind:'references'},async()=>body);
    assert.equal(result.status,'error');
    assert.ok(['invalid_upstream_response','identity_mismatch'].includes(result.error.kind));
  }
});

test('reports incomplete bibliographic metadata without discarding the relationship',async()=>{
  const result=await readEuropePmcRelations({source:'MED',id:'13054692',kind:'references'},async()=>
    response('references',[{title:'An unmatched bibliography entry',authorString:'Example Author'}],1));
  assert.equal(result.status,'partial');
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].source_url,null);
  assert.deepEqual(result.items[0].missing_fields,['source','id','journal','year']);
});

test('reads only the requested page and reports continuation and a verified end',async()=>{
  for (const kind of ['references','citations']) {
    let calls=0;
    const read=page=>readEuropePmcRelations({source:'MED',id:'100',kind,limit:2,page},async url=>{
      calls++;
      assert.equal(url.searchParams.get('page'),String(page));
      assert.equal(url.searchParams.get('pageSize'),'2');
      const items=page===2 ? [3,4] : page===3 ? [5] : [];
      return {...response(kind,items.map(id=>({...reference,id:String(id),title:`Fixture ${id}`})),5,'100'),
        request:{source:'MED',id:'100',pageSize:2,offSet:page-(kind==='citations'?1:0)}};
    });
    const middle=await read(2);
    assert.equal(middle.page,2);
    assert.equal(middle.next_page,3);
    assert.deepEqual(middle.items.map(item=>item.id),['3','4']);
    const last=await read(3);
    assert.equal(last.next_page,null);
    assert.equal(last.returned_count,1);
    const end=await read(4);
    assert.equal(end.status,'empty');
    assert.equal(end.total,5);
    assert.equal(end.next_page,null);
    assert.equal(calls,3);
  }
});

test('rejects a page mismatch and withholds continuation for a short page within coverage',async()=>{
  const args={source:'MED',id:'100',kind:'references',limit:2,page:2};
  const body=response('references',[{...reference,id:'3',title:'Fixture'}],5,'100');
  const mismatch=await readEuropePmcRelations(args,async()=>({...body,
    request:{source:'MED',id:'100',pageSize:2,offSet:1}}));
  assert.equal(mismatch.error.kind,'invalid_upstream_response');
  const unverified=await readEuropePmcRelations(args,async()=>({...body,
    request:{source:'MED',id:'100',pageSize:2}}));
  assert.equal(unverified.error.kind,'invalid_upstream_response');
  const short=await readEuropePmcRelations(args,async()=>({...body,
    request:{source:'MED',id:'100',pageSize:2,offSet:2}}));
  assert.equal(short.status,'partial');
  assert.equal(short.returned_count,1);
  assert.equal(short.next_page,null);
});

test('validates bounded inputs before making a request',async()=>{
  let calls=0;
  for(const input of [
    {source:'MED/PMC',id:'13054692',kind:'references',limit:8},
    {source:'MED',id:'../other',kind:'references',limit:8},
    {source:'MED',id:'13054692',kind:'other',limit:8},
    {source:'MED',id:'13054692',kind:'references',limit:9},
    {source:'MED',id:'13054692',kind:'references',page:0},
    {source:'MED',id:'13054692',kind:'references',page:1001},
  ]){
    const result=await readEuropePmcRelations(input,async()=>{calls++;return {};});
    assert.equal(result.status,'error');
    assert.equal(result.error.kind,'invalid_input');
  }
  assert.equal(calls,0);
});
