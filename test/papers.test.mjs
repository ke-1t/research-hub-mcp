import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderError } from '../network.mjs';
import { createPaperClient } from '../papers.mjs';

const doi='10.1234/example.1';
const crossref={DOI:doi,title:['A <i>synthetic</i> title'],author:[{given:'Sample',family:'Author'}],
  'container-title':['Example Journal'],'published-online':{'date-parts':[[2025,2]]},
  'update-to':[{type:'retraction',DOI:'10.1234/other'}]};
const historicalCrossrefNotice={DOI:'10.1021/am300292v','updated-by':[{
  DOI:'10.1021/acsami.9b11759',type:'retraction',label:'Retraction',source:'retraction-watch',
  updated:{'date-parts':[[2019,7,26]],'date-time':'2019-07-26T00:00:00Z',timestamp:1564099200000},
  'record-id':'20946',
}]};
const med={source:'MED',id:'42',pmid:'42',doi,title:'A synthetic title',
  journalInfo:{journal:{title:'Example Journal'},dateOfPublication:'2025 Jan-Feb'},
  firstPublicationDate:'2025-01-01',authorList:{author:[{fullName:'Sample Author'}]},
  commentCorrectionList:{commentCorrection:[
    {type:'Comment in',source:'MED',id:'40',reference:'Do not expose this reference text.'},
    {type:'Erratum in',source:'MED',id:'43'},
    {type:'Retraction in',source:'MED',id:'44'},
    {type:'Erratum for',source:'MED',id:'45'},
  ]},abstractText:'Do not expose this abstract.',fullTextUrlList:{fullTextUrl:[{url:'https://example.invalid/full'}]}};
const ep=(items,total=items.length)=>({hitCount:total,resultList:{result:items}});
const reader=json=>createPaperClient({json,intervals:{crossref:0,europe_pmc:0,datacite:0}});
const statusReader=json=>createPaperClient({json,intervals:{crossref:0,europe_pmc:0,openalex:0}});

test('bibliographic grouping keeps Europe PMC provenance and editorial direction',async()=>{
  const c=reader(async url=>{
    if(url.hostname==='api.crossref.org'){
      assert.equal(url.searchParams.get('query.bibliographic'),'synthetic title');
      return {status:'ok',message:{items:[crossref],'total-results':1}};
    }
    assert.equal(url.origin,'https://www.ebi.ac.uk');
    assert.equal(url.pathname,'/europepmc/webservices/rest/search');
    assert.deepEqual(Object.fromEntries(url.searchParams),{query:'("synthetic" AND "title") AND SRC:MED',format:'json',resultType:'core',pageSize:'2'});
    return ep([med],2);
  });
  const result=await c.searchPapers({query:'synthetic title',source:'all',limit:2});
  assert.equal(result.status,'partial');
  assert.deepEqual(result.sources.map(s=>[s.source,s.status,s.omitted_count]),[['crossref','ok',0],['europe_pmc','partial',1]]);
  assert.equal(result.groups.length,1);
  assert.deepEqual(result.groups[0].ids,{doi,pmid:'42'});
  assert.equal(result.groups[0].identity_conflict,false);
  const [cr,em]=result.groups[0].records;
  assert.equal(em.source,'europe_pmc');
  assert.equal(em.source_url,'https://europepmc.org/article/MED/42');
  assert.deepEqual(cr.publication_dates,[{kind:'published-online',parts:[2025,2]}]);
  assert.deepEqual(em.publication_dates,[{kind:'journal_issue',value:'2025 Jan-Feb'},
    {kind:'provider_first_publication',value:'2025-01-01'}]);
  assert.equal(em.title,cr.title);
  assert.deepEqual(em.authors,['Sample Author']);
  assert.equal(cr.editorial.status,'unknown');
  assert.equal(cr.editorial.notices[0].direction,'issued_by_record');
  assert.equal(em.editorial.status,'retracted');
  assert.deepEqual(em.editorial.notices.map(n=>[n.kind,n.direction,n.pmid]),
    [['correction','about_record','43'],['retraction','about_record','44'],['correction','issued_by_record','45']]);
  assert.ok(!JSON.stringify(result).includes('Do not expose'));
  assert.ok(!JSON.stringify(result).includes('example.invalid/full'));
});

test('lookup validates DOI and PMID identity and treats comments separately from corrections',async()=>{
  const c=reader(async url=>{
    if(url.hostname==='api.crossref.org'){
      assert.equal(url.href,'https://api.crossref.org/works/'+doi);
      return {status:'ok',message:{DOI:doi,'updated-by':[{type:'correction',doi:'10.1234/example.2',source:'publisher'}]}};
    }
    assert.equal(url.searchParams.get('query'),'EXT_ID:42 AND SRC:MED');
    return ep([{...med,commentCorrectionList:{commentCorrection:[{type:'Comment in',source:'MED',id:'40'}]}}]);
  });
  const d=await c.getPaper({id:'doi:10.1234/EXAMPLE.1'});
  assert.equal(d.record.editorial.status,'corrected');
  assert.equal(d.record.editorial.notices[0].source,undefined);
  assert.deepEqual(d.record.missing_fields,['title','journal','authors','publication_dates','pmid']);
  const p=await c.getPaper({id:'PMID:42'});
  assert.equal(p.record.ids.pmid,'42');
  assert.equal(p.record.editorial.status,'unknown');
  assert.equal(p.record.editorial.notices.length,0);
  assert.equal((await c.getPaper({id:'10.1234/../invalid'})).error.kind,'invalid_input');
  const wrong=reader(async()=>ep([{...med,id:'43',pmid:'43'}]));
  assert.equal((await wrong.getPaper({id:'42'})).error.kind,'identity_mismatch');
  const mixed=reader(async()=>ep([{...med,source:'PMC'}]));
  assert.equal((await mixed.getPaper({id:'42'})).error.kind,'identity_mismatch');
  const book=reader(async()=>ep([{...med,pubTypeList:{pubType:['Book Chapter']}}]));
  assert.equal((await book.getPaper({id:'42'})).error.kind,'unsupported_record');
});

test('an explicit Europe PMC DOI lookup verifies the exact indexed work and retains both article IDs',async()=>{
  const c=reader(async url=>{
    assert.equal(url.hostname,'www.ebi.ac.uk');
    assert.equal(url.searchParams.get('query'),'DOI:"10.1234/example.1" AND SRC:MED');
    return ep([{...med,pmcid:'PMC741'}]);
  });
  const result=await c.getPaper({id:'doi:10.1234/EXAMPLE.1',source:'europe_pmc'});
  assert.equal(result.status,'ok');
  assert.deepEqual(result.record.ids,{doi,pmid:'42',pmcid:'PMC741'});
  assert.equal(result.record.editorial.status,'retracted');
  assert.equal((await reader(async()=>ep([])).getPaper({id:doi,source:'europe_pmc'})).error.kind,'not_found');
  for(const data of [ep([med],2),ep([{...med,doi:'10.1234/other'}])]){
    assert.equal((await reader(async()=>data).getPaper({id:doi,source:'europe_pmc'})).error.kind,'identity_mismatch');
  }
  const noRequests=reader(async()=>{assert.fail('invalid DOI should not be sent');});
  assert.equal((await noRequests.getPaper({id:'10.1234/bad"value',source:'europe_pmc'})).error.kind,'invalid_input');
});

test('OpenAlex singleton lookup verifies a requested DOI, PMID, PMCID or OpenAlex work ID independently',async()=>{
  const openalex='https://openalex.org/W123456';
  const item={id:openalex,doi:'https://doi.org/'+doi,title:'Synthetic fixture title',
    ids:{doi:'https://doi.org/'+doi,pmid:'https://pubmed.ncbi.nlm.nih.gov/42/',
      pmcid:'https://www.ncbi.nlm.nih.gov/pmc/articles/741'},is_retracted:false};
  const requestPaths=['doi:'+doi,'pmid:42','pmcid:PMC741','W123456'].map(encodeURIComponent);
  const c=createPaperClient({json:async url=>{
    assert.equal(url.origin,'https://api.openalex.org');
    assert.equal(url.pathname,'/works/'+requestPaths.shift());
    assert.match(url.searchParams.get('select'),/\bids\b/);
    return item;
  },intervals:{crossref:0,europe_pmc:0,openalex:0}});
  for(const id of [doi,'PMID:42','PMC741',openalex]){
    const result=await c.getPaper({id,source:'openalex'});
    assert.equal(result.status,'ok',id);
    assert.deepEqual(result.record.ids,{doi,pmid:'42',pmcid:'PMC741',openalex:'W123456'});
    assert.equal(result.record.editorial.status,'unknown');
  }
  const conflict=reader(async()=>({...item,doi:'https://doi.org/10.1234/another'}));
  assert.equal((await conflict.getPaper({id:doi,source:'openalex'})).error.kind,'identity_mismatch');
  const wrongSource=reader(async()=>({...item,ids:{pmid:'https://example.org/42'}}));
  assert.equal((await wrongSource.getPaper({id:'42',source:'openalex'})).error.kind,'identity_mismatch');
});

test('opt-in exact DOI status cross-check keeps Crossref, OpenAlex and Europe PMC independent',async()=>{
  const retractionDoi='10.1234/retraction.1';
  const article={...crossref,'updated-by':[{type:'retraction',DOI:retractionDoi,source:'retraction-watch'}]};
  const openAlex={id:'https://openalex.org/W123456',doi:'https://doi.org/'+doi,
    ids:{doi:'https://doi.org/'+doi},is_retracted:true};
  const requests=[];
  const c=statusReader(async url=>{
    requests.push(url.origin);
    if(url.hostname==='api.crossref.org'){
      assert.equal(url.pathname,'/works/'+doi);
      return {status:'ok',message:article};
    }
    if(url.hostname==='api.openalex.org'){
      assert.equal(url.pathname,'/works/'+encodeURIComponent('doi:'+doi));
      assert.match(url.searchParams.get('select'),/\bis_retracted\b/);
      return openAlex;
    }
    assert.equal(url.hostname,'www.ebi.ac.uk');
    assert.equal(url.searchParams.get('query'),'DOI:"'+doi+'" AND SRC:MED');
    return ep([{...med,commentCorrectionList:{commentCorrection:[{type:'Retraction in',source:'MED',id:'44'}]}}]);
  });
  const result=await c.getPaper({id:'doi:10.1234/EXAMPLE.1',cross_check_status:true,include_europe_pmc_status:true});
  assert.equal(result.status,'ok');
  assert.equal(result.requested_doi,doi);
  assert.equal(result.coverage,'one_exact_lookup_per_source');
  assert.deepEqual(result.requested_sources,['crossref','openalex','europe_pmc']);
  assert.deepEqual(result.sources.map(({source,status})=>[source,status]),[
    ['crossref','ok'],['openalex','ok'],['europe_pmc','ok'],
  ]);
  assert.deepEqual(result.sources[0].ids,{doi});
  assert.deepEqual(result.sources[0].editorial.notices.map(({kind,direction,source})=>[kind,direction,source]),[
    ['retraction','about_record','retraction-watch'],
    ['retraction','issued_by_record',null],
  ]);
  assert.equal(result.sources[0].editorial.status,'retracted');
  assert.equal(result.sources[1].is_retracted,true);
  assert.equal(result.sources[1].retraction_flag_status,'reported');
  assert.equal(result.sources[1].editorial.status,'retracted');
  assert.equal(result.sources[2].ids.doi,doi);
  assert.equal(result.sources[2].editorial.status,'retracted');
  assert.deepEqual(requests.sort(),['https://api.crossref.org','https://api.openalex.org','https://www.ebi.ac.uk']);
  assert.ok(!JSON.stringify(result).includes('Do not expose this abstract.'));
  assert.ok(!JSON.stringify(result).includes('example.invalid/full'));
});

test('Crossref notice publication dates stay distinct from metadata deposit dates and source flags',async()=>{
  const historicalDoi='10.1021/am300292v';
  const record={...historicalCrossrefNotice,deposited:{
    'date-parts':[[2020,8,1]],'date-time':'2020-08-01T00:00:00Z',timestamp:1596240000000,
  }};
  const c=statusReader(async url=>{
    if(url.hostname==='api.crossref.org'){
      assert.equal(url.pathname,'/works/'+historicalDoi);
      return {status:'ok',message:record};
    }
    assert.equal(url.hostname,'api.openalex.org');
    const openAlexDoi='https://doi.org/'+historicalDoi;
    return {id:'https://openalex.org/W123456',doi:openAlexDoi,ids:{doi:openAlexDoi},is_retracted:false};
  });
  const result=await c.getPaper({id:historicalDoi,cross_check_status:true});
  assert.equal(result.status,'ok');
  assert.deepEqual(result.requested_sources,['crossref','openalex']);
  assert.equal(result.sources.length,2);
  assert.equal(result.sources[0].metadata_deposited_date.kind,'deposited');
  assert.deepEqual(result.sources[0].metadata_deposited_date.parts,[2020,8,1]);
  assert.deepEqual(result.sources[0].editorial.notices,[{
    kind:'retraction',type:'retraction',direction:'about_record',doi:'10.1021/acsami.9b11759',pmid:null,
    source:'retraction-watch',notice_date:{kind:'published',parts:[2019,7,26]},
  }]);
  assert.equal(result.sources[0].editorial.status,'retracted');
  assert.equal(result.sources[1].is_retracted,false);
  assert.equal(result.sources[1].editorial.status,'unknown');
});

test('OpenAlex false and missing retraction flags remain explicit without a not-retracted inference',async()=>{
  for(const fixture of [
    {flag:false,value:false,state:'reported'},
    {flag:undefined,value:null,state:'missing'},
  ]){
    const item={id:'https://openalex.org/W123456',doi:'https://doi.org/'+doi,
      ids:{doi:'https://doi.org/'+doi},...(fixture.flag===undefined?{}:{is_retracted:fixture.flag})};
    const result=await statusReader(async url=>{
      if(url.hostname==='api.crossref.org')return {status:'ok',message:{...crossref,DOI:doi}};
      if(url.hostname==='api.openalex.org')return item;
    }).getPaper({id:doi,cross_check_status:true});
    assert.deepEqual(result.requested_sources,['crossref','openalex']);
    assert.deepEqual(result.sources.map(source=>source.source),['crossref','openalex']);
    const openAlexResult=result.sources.find(source=>source.source==='openalex');
    assert.equal(openAlexResult.status,'ok');
    assert.equal(openAlexResult.is_retracted,fixture.value);
    assert.equal(openAlexResult.retraction_flag_status,fixture.state);
    assert.equal(openAlexResult.editorial.status,'unknown');
  }
});

test('status cross-check reports provider failures and misses without fallback',async()=>{
  const openAlex={id:'https://openalex.org/W123456',doi:'https://doi.org/'+doi,
    ids:{doi:'https://doi.org/'+doi},is_retracted:false};
  const calls=[];
  const result=await statusReader(async url=>{
    calls.push(url.hostname);
    if(url.hostname==='api.crossref.org')throw new ReaderError('rate_limited','Limit reached.',429);
    if(url.hostname==='api.openalex.org')return openAlex;
    return ep([]);
  }).getPaper({id:doi,cross_check_status:true,include_europe_pmc_status:true});
  assert.equal(result.status,'partial');
  assert.deepEqual(result.sources.map(({source,status})=>[source,status]),[
    ['crossref','error'],['openalex','ok'],['europe_pmc','not_found'],
  ]);
  assert.deepEqual(result.sources[0].error,{kind:'rate_limited',message:'Limit reached.',upstream_status:429});
  assert.equal(result.sources[1].is_retracted,false);
  assert.equal(result.sources[1].editorial.status,'unknown');
  assert.equal(result.sources[2].error.kind,'not_found');
  assert.deepEqual(calls.sort(),['api.crossref.org','api.openalex.org','www.ebi.ac.uk']);
});

test('status cross-check rejects mismatched provider identities and invalid scopes',async()=>{
  const wrongDoi='10.1234/other';
  const calls=[];
  const c=statusReader(async url=>{
    calls.push(url.hostname);
    if(url.hostname==='api.crossref.org')return {status:'ok',message:{...crossref,DOI:wrongDoi}};
    if(url.hostname==='api.openalex.org')return {id:'https://openalex.org/W123456',doi:'https://doi.org/'+wrongDoi,
      ids:{doi:'https://doi.org/'+wrongDoi},is_retracted:true};
    return ep([{...med,doi:wrongDoi}]);
  });
  const result=await c.getPaper({id:doi,cross_check_status:true,include_europe_pmc_status:true});
  assert.equal(result.status,'error');
  assert.equal(result.error.kind,'provider_unavailable');
  assert.deepEqual(result.sources.map(source=>[source.source,source.status,source.error?.kind]),[
    ['crossref','error','identity_mismatch'],['openalex','error','identity_mismatch'],
    ['europe_pmc','error','identity_mismatch'],
  ]);
  assert.equal(calls.length,3);
  const noRequests=statusReader(async()=>assert.fail('invalid status-check scope must not call a provider'));
  assert.equal((await noRequests.getPaper({id:'PMID:42',cross_check_status:true})).error.kind,'invalid_input');
  assert.equal((await noRequests.getPaper({id:doi,source:'openalex',cross_check_status:true})).error.kind,'invalid_input');
  assert.equal((await noRequests.getPaper({id:doi,include_citations:true,cross_check_status:true})).error.kind,'invalid_input');
  assert.equal((await noRequests.getPaper({id:doi,cross_check_status:'true'})).error.kind,'invalid_input');
  assert.equal((await noRequests.getPaper({id:doi,include_europe_pmc_status:true})).error.kind,'invalid_input');
});

test('OpenAlex incoming citations require exact referenced-work membership and stay one page',async()=>{
  const work='W123456';
  const targetUrl='https://openalex.org/'+work;
  const metadata={id:targetUrl,doi:'https://doi.org/'+doi,title:'Synthetic target',
    ids:{doi:'https://doi.org/'+doi},cited_by_count:2,is_retracted:false};
  let calls=0;
  const c=createPaperClient({json:async url=>{
    calls++;
    assert.equal(url.origin,'https://api.openalex.org');
    if(calls===1){
      assert.equal(url.pathname,'/works/'+work);
      assert.equal(url.searchParams.get('select'),'id,doi,title,publication_year,primary_location,type,cited_by_count,authorships,is_retracted,ids');
      return metadata;
    }
    assert.equal(url.pathname,'/works');
    assert.equal(url.searchParams.get('filter'),'cites:'+work);
    assert.equal(url.searchParams.get('per_page'),'2');
    assert.equal(url.searchParams.get('select'),'id,doi,referenced_works,cited_by_count');
    assert.equal(url.searchParams.has('page'),false);
    return {meta:{count:2},results:[
      {id:'https://openalex.org/W765432',doi:'https://doi.org/10.1234/citing.1',
        referenced_works:[targetUrl],cited_by_count:3},
      {id:'https://openalex.org/W765433',doi:null,referenced_works:[targetUrl],cited_by_count:0},
    ]};
  },intervals:{crossref:0,europe_pmc:0,openalex:0}});
  const result=await c.getPaper({id:work,source:'openalex',include_citations:true,citation_limit:2});
  assert.equal(calls,2);
  assert.equal(result.status,'ok');
  assert.equal(result.record.ids.openalex,work);
  const relation=result.relations.citations;
  assert.equal(relation.status,'ok');
  assert.equal(relation.provider,'openalex');
  assert.equal(relation.relation,'citations');
  assert.equal(relation.source_url,
    'https://api.openalex.org/works?filter=cites%3AW123456&per_page=2&select=id%2Cdoi%2Creferenced_works%2Ccited_by_count');
  assert.deepEqual(relation.target,{source:'openalex',id:work,source_url:targetUrl});
  assert.equal(relation.total,2);
  assert.equal(relation.returned_count,2);
  assert.equal(relation.invalid_count,0);
  assert.equal(relation.unverified_count,0);
  assert.equal(relation.truncated,false);
  assert.deepEqual(relation.items,[
    {source_id:'W765432',source_url:'https://openalex.org/W765432',target_id:work,
      doi:'10.1234/citing.1',cited_by_count:3},
    {source_id:'W765433',source_url:'https://openalex.org/W765433',target_id:work,
      doi:null,cited_by_count:0},
  ]);
});

test('OpenAlex citation pages expose continuation and omit rows without exact membership',async()=>{
  const work='W123456';
  const targetUrl='https://openalex.org/'+work;
  let calls=0;
  const c=createPaperClient({json:async url=>{
    calls++;
    if(calls===1)return {id:targetUrl,doi:'https://doi.org/'+doi,ids:{doi:'https://doi.org/'+doi}};
    assert.equal(url.searchParams.get('filter'),'cites:'+work);
    assert.equal(url.searchParams.get('page'),'2');
    assert.equal(url.searchParams.get('per_page'),'3');
    return {meta:{count:7},results:[
      {id:'https://openalex.org/W765432',doi:null,referenced_works:[targetUrl],cited_by_count:1},
      {id:'https://openalex.org/W765433',doi:null,referenced_works:['https://openalex.org/W999'],cited_by_count:0},
      {id:targetUrl,doi:null,referenced_works:[targetUrl],cited_by_count:0},
    ]};
  },intervals:{crossref:0,europe_pmc:0,openalex:0}});
  const result=await c.getPaper({id:work,source:'openalex',include_citations:true,citation_limit:3,citation_page:2});
  assert.equal(calls,2);
  assert.equal(result.status,'partial');
  const relation=result.relations.citations;
  assert.equal(relation.status,'partial');
  assert.equal(relation.page,2);
  assert.equal(relation.next_page,3);
  assert.equal(relation.total,7);
  assert.equal(relation.source_url,
    'https://api.openalex.org/works?filter=cites%3AW123456&per_page=3&select=id%2Cdoi%2Creferenced_works%2Ccited_by_count&page=2');
  assert.notEqual(relation.source_url,relation.target.source_url);
  assert.equal(relation.returned_count,1);
  assert.equal(relation.invalid_count,1);
  assert.equal(relation.unverified_count,1);
  assert.equal(relation.truncated,true);
  assert.deepEqual(relation.items.map(item=>[item.source_id,item.target_id]),[['W765432',work]]);
});

test('OpenAlex citation empty and request errors retain exact metadata; other selectors stay ineligible',async()=>{
  const work='W123456';
  const targetUrl='https://openalex.org/'+work;
  const metadata={id:targetUrl,doi:'https://doi.org/'+doi,ids:{doi:'https://doi.org/'+doi}};
  let emptyCalls=0;
  const empty=createPaperClient({json:async()=>++emptyCalls===1?metadata:{meta:{count:0},results:[]},
    intervals:{crossref:0,europe_pmc:0,openalex:0}});
  const noCitations=await empty.getPaper({id:work,source:'openalex',include_citations:true});
  assert.equal(noCitations.status,'ok');
  assert.equal(noCitations.relations.citations.status,'empty');
  assert.equal(noCitations.relations.citations.total,0);
  assert.deepEqual(noCitations.relations.citations.items,[]);
  assert.equal(emptyCalls,2);

  let timedCalls=0;
  const timed=createPaperClient({json:async()=>++timedCalls===1?metadata:{meta:{count:2,timed_out:true},results:[
    {id:'https://openalex.org/W765432',doi:null,referenced_works:[targetUrl],cited_by_count:1},
    {id:'https://openalex.org/W765433',doi:null,referenced_works:[targetUrl],cited_by_count:0},
  ]},intervals:{crossref:0,europe_pmc:0,openalex:0}});
  const incomplete=await timed.getPaper({id:work,source:'openalex',include_citations:true,citation_limit:2});
  assert.equal(incomplete.status,'partial');
  assert.equal(incomplete.relations.citations.status,'partial');
  assert.equal(incomplete.relations.citations.provider_timed_out,true);
  assert.equal(incomplete.relations.citations.truncated,true);

  let failedCalls=0;
  const failed=createPaperClient({json:async()=>{
    if(++failedCalls===1)return metadata;
    throw new ReaderError('rate_limited','Limit reached.',429);
  },intervals:{crossref:0,europe_pmc:0,openalex:0}});
  const partial=await failed.getPaper({id:work,source:'openalex',include_citations:true});
  assert.equal(failedCalls,2);
  assert.equal(partial.status,'partial');
  assert.equal(partial.record.ids.openalex,work);
  assert.equal(partial.relations.citations.status,'error');
  assert.equal(partial.relations.citations.source_url,
    'https://api.openalex.org/works?filter=cites%3AW123456&per_page=4&select=id%2Cdoi%2Creferenced_works%2Ccited_by_count');
  assert.equal(partial.relations.citations.error.kind,'rate_limited');
  assert.equal(partial.relations.citations.error.upstream_status,429);

  let ineligibleCalls=0;
  const ineligible=createPaperClient({json:async()=>{ineligibleCalls++;return metadata;},
    intervals:{crossref:0,europe_pmc:0,openalex:0}});
  const wrongId=await ineligible.getPaper({id:doi,source:'openalex',include_citations:true});
  assert.equal(wrongId.error.kind,'invalid_input');
  assert.match(wrongId.error.message,/OpenAlex W ID.*include_references/);
  const references=await ineligible.getPaper({id:work,source:'openalex',include_references:true});
  assert.equal(references.error.kind,'invalid_input');
  assert.match(references.error.message,/OpenAlex W ID.*include_references/);
  assert.equal(ineligibleCalls,0);
});

test('a genuine zero, provider throttle and the PubMed search alias stay distinct',async()=>{
  let crossrefCalls=0;
  let epCalls=0;
  const c=reader(async url=>{
    if(url.hostname==='www.ebi.ac.uk'){
      epCalls++;
      return ep([]);
    }
    if(++crossrefCalls===1)return {status:'ok',message:{items:[],'total-results':0}};
    const rate=new ReaderError('rate_limited','Limit reached.',429);
    rate.retryAfter='25';
    throw rate;
  });
  assert.equal((await c.searchPapers({query:'synthetic'})).status,'empty');
  const alias=await c.searchPapers({query:'synthetic',source:'pubmed'});
  assert.equal(alias.requested_source,'pubmed');
  assert.equal(alias.sources[0].source,'europe_pmc');
  const mixed=await c.searchPapers({query:'synthetic',source:'all'});
  assert.equal(mixed.status,'partial');
  assert.deepEqual(mixed.sources.map(s=>s.error?.kind??s.status),['rate_limited','empty']);
  assert.equal(mixed.sources[0].error.upstream_status,429);
  assert.equal((await c.getPaper({id:doi})).error.kind,'rate_limited');
  assert.equal((await c.getPaper({id:'42'})).error.kind,'not_found');
  assert.equal(crossrefCalls,2);
  assert.equal(epCalls,3);
});

test('DataCite returns public dataset metadata, with exact DOI identity and scoped search outcomes',async()=>{
  const query=`Synthetic's "dataset"`;
  const dataset={id:doi,type:'dois',attributes:{doi,state:'findable',titles:[{title:'Synthetic dataset'}],
    publisher:{name:'Example repository'},creators:[{name:'Example Author'}],publicationYear:2026,
    types:{resourceTypeGeneral:'Dataset'},url:'https://example.invalid/asset'}};
  const data=(items,total=items.length)=>({meta:{total},data:items});
  const c=reader(async url=>{
    assert.equal(url.origin,'https://api.datacite.org');
    assert.ok(url.searchParams.get('fields[dois]').includes('publicationYear'));
    if(url.pathname==='/dois'){
      assert.equal(url.searchParams.get('query'),'titles.title:'+JSON.stringify(query));
      assert.equal(url.searchParams.get('page[size]'),'2');
      assert.equal(url.searchParams.get('resource-type-id'),null);
      return data([dataset],2);
    }
    assert.equal(url.pathname,'/dois/'+doi);
    assert.equal(url.searchParams.get('fields[dois]'),'doi,titles,creators,publicationYear,types,publisher,state');
    return {data:dataset};
  });
  const batch=await c.searchPapers({query,source:'datacite',limit:2});
  assert.equal(batch.status,'partial');
  assert.equal(batch.sources[0].omitted_count,1);
  const exact=await c.getPaper({id:'doi:'+doi.toUpperCase(),source:'datacite'});
  assert.deepEqual(Object.keys(exact),['status','record']);
  assert.equal(exact.record.source,'datacite');
  assert.equal(exact.record.publisher,'Example repository');
  assert.equal(exact.record.resource_type,'Dataset');
  assert.deepEqual(exact.record.publication_dates,[{kind:'publication_year',parts:[2026]}]);
  assert.ok(!JSON.stringify(exact).includes('example.invalid/asset'));
  const wrong=reader(async()=>({data:{...dataset,id:'10.1234/other'}}));
  assert.equal((await wrong.getPaper({id:doi,source:'datacite'})).error.kind,'identity_mismatch');
  const unavailable=reader(async()=>({data:{...dataset,attributes:{...dataset.attributes,state:'registered'}}}));
  assert.equal((await unavailable.getPaper({id:doi,source:'datacite'})).error.kind,'not_found');
  const zero=reader(async()=>data([]));
  assert.equal((await zero.searchPapers({query:'synthetic dataset',source:'datacite'})).status,'empty');
  const limited=reader(async()=>{throw new ReaderError('rate_limited','Rate limited',429);});
  assert.equal((await limited.searchPapers({query:'synthetic dataset',source:'datacite'})).error.kind,'rate_limited');
});

test('DataCite resource-type filtering is provider-scoped and supports datasets and software',async()=>{
  const dataset={id:'10.1234/dataset',type:'dois',attributes:{doi:'10.1234/dataset',state:'findable',
    titles:[{title:'Climate observations'}],publisher:'Example repository',creators:[{name:'Example Author'}],
    publicationYear:2026,types:{resourceTypeGeneral:'Dataset'}}};
  const software={id:'10.1234/software',type:'dois',attributes:{doi:'10.1234/software',state:'findable',
    titles:[{title:'Climate analysis software'}],publisher:'Example repository',creators:[{name:'Example Author'}],
    publicationYear:2026,types:{resourceTypeGeneral:'Software'}}};
  const requests=[];
  const c=reader(async url=>{
    requests.push(url);
    assert.equal(url.origin,'https://api.datacite.org');
    assert.equal(url.searchParams.get('query'),'titles.title:'+JSON.stringify('climate'));
    assert.equal(url.searchParams.get('page[size]'),'1');
    const resourceType=url.searchParams.get('resource-type-id');
    const item=resourceType==='dataset'?dataset:software;
    return {meta:{total:1},data:[item]};
  });
  const datasetResult=await c.searchPapers({query:'climate',source:'datacite',limit:1,datacite_resource_type:'dataset'});
  assert.equal(requests[0].searchParams.get('resource-type-id'),'dataset');
  assert.equal(datasetResult.status,'ok');
  assert.equal(datasetResult.groups[0].records[0].resource_type,'Dataset');
  const softwareResult=await c.searchPapers({query:'climate',source:'datacite',limit:1,datacite_resource_type:'software'});
  assert.equal(requests[1].searchParams.get('resource-type-id'),'software');
  assert.equal(softwareResult.status,'ok');
  assert.equal(softwareResult.groups[0].records[0].resource_type,'Software');

  let unrelatedProviderCalls=0;
  const scoped=reader(async()=>{unrelatedProviderCalls++;return {status:'ok',message:{items:[],'total-results':0}};});
  const rejected=await scoped.searchPapers({query:'climate',source:'all',datacite_resource_type:'dataset'});
  assert.equal(rejected.error.kind,'invalid_input');
  assert.equal(unrelatedProviderCalls,0);
  const unsupported=await scoped.searchPapers({query:'climate',source:'datacite',datacite_resource_type:'preprint'});
  assert.equal(unsupported.error.kind,'invalid_input');
  assert.equal(unrelatedProviderCalls,0);
});

test('DataCite exact lookup returns only deposited relationships from the matched DOI',async()=>{
  const relationTypes=['IsSupplementTo','IsSupplementedBy','IsPartOf','HasPart','IsVersionOf','IsNewVersionOf'];
  const relationships=relationTypes.map((relationType,index)=>({relationType,
    relatedIdentifier:index===0?'https://example.org/record':`10.1234/target.${index}`,
    relatedIdentifierType:index===0?'URL':'DOI'}));
  let calls=0;
  const c=reader(async url=>{
    calls++;
    assert.equal(url.origin,'https://api.datacite.org');
    assert.equal(url.pathname,'/dois/'+doi);
    assert.match(url.searchParams.get('fields[dois]'),/\brelatedIdentifiers\b/);
    return {data:{id:doi,type:'dois',attributes:{doi,state:'findable',relatedIdentifiers:relationships}}};
  });
  const requested=await c.getPaper({id:doi,source:'datacite',include_related_identifiers:true});
  assert.equal(requested.status,'ok');
  const output=requested.relations.related_identifiers;
  assert.equal(output.status,'ok');
  assert.equal(output.source,'datacite');
  assert.equal(output.source_doi,doi);
  assert.equal(output.direction,'source_to_related');
  assert.deepEqual(output.items,relationships.map(row=>({relation_type:row.relationType,
    identifier:row.relatedIdentifier,identifier_type:row.relatedIdentifierType})));
  assert.equal(calls,1);
  const unsupported=await c.getPaper({id:doi,include_related_identifiers:true});
  assert.equal(unsupported.error.kind,'invalid_input');
  assert.equal((await c.getPaper({id:doi,source:'datacite',include_related_identifiers:'true'})).error.kind,'invalid_input');
  assert.equal(calls,1);
});

test('DataCite distinguishes missing, empty, invalid, out-of-scope and capped related metadata',async()=>{
  const relation={relationType:'IsPartOf',relatedIdentifier:'10.1234/other',relatedIdentifierType:'DOI'};
  const cases=[
    {raw:undefined,status:'missing',count:0,invalid:0,excluded:0},
    {raw:[],status:'empty',count:0,invalid:0,excluded:0},
    {raw:{},status:'invalid',count:0,invalid:0,excluded:0},
    {raw:[{...relation,relationType:'IsCitedBy'}],status:'out_of_scope',count:0,invalid:0,excluded:1},
    {raw:[relation,{...relation,relatedIdentifier:doi},{...relation,relatedIdentifier:'non-doi'},
        {...relation,relatedIdentifier:'javascript:example()',relatedIdentifierType:'URL'},
        {...relation,relatedIdentifier:'https://example.org/record?token=fixture',relatedIdentifierType:'URL'},
        {...relation,relatedIdentifier:'10.1234/mislabeled',relatedIdentifierType:'arXiv'},
        {...relation,relatedIdentifier:'arXiv:0706.0001',relatedIdentifierType:'arXiv'}],
      status:'partial',count:2,invalid:5,excluded:0},
    {raw:Array.from({length:21},(_,index)=>({...relation,relatedIdentifier:`10.1234/target.${index}`})),
      status:'partial',count:20,invalid:0,excluded:0,truncated:true},
  ];
  for(const fixture of cases){
    const c=reader(async()=>({data:{id:doi,type:'dois',attributes:{doi,state:'findable',
      ...(fixture.raw!==undefined?{relatedIdentifiers:fixture.raw}:{})}}}));
    const p=await c.getPaper({id:doi,source:'datacite',include_related_identifiers:true});
    assert.equal(p.record.ids.doi,doi);
    const output=p.relations.related_identifiers;
    assert.equal(output.status,fixture.status);
    assert.equal(output.items.length,fixture.count);
    assert.equal(output.invalid_count,fixture.invalid);
    assert.equal(output.out_of_scope_count,fixture.excluded);
    assert.equal(output.truncated,fixture.truncated??false);
  }
});

test('DataCite retains official arXiv article URLs as deposited identifiers',async()=>{
  const valid=['arXiv:0706.0001','https://arxiv.org/abs/0706.0001','https://arxiv.org/pdf/hep-th/9901001v2.pdf',
    'https://arxiv.org/html/2501.00001v1'];
  const malformed=['https://example.org/abs/0706.0001','https://arxiv.org/abs/0706.0001?token=fixture',
    'https://arxiv.org/abs/0706.0001.pdf','https://arxiv.org/abs/arXiv:0706.0001'];
  const relatedIdentifiers=[...valid,...malformed].map(relatedIdentifier=>({
    relationType:'IsSupplementTo',relatedIdentifierType:'arXiv',relatedIdentifier,
  }));
  const c=reader(async()=>({data:{id:doi,type:'dois',attributes:{doi,state:'findable',relatedIdentifiers}}}));
  const result=await c.getPaper({id:doi,source:'datacite',include_related_identifiers:true});
  assert.equal(result.status,'partial');
  assert.deepEqual(result.relations.related_identifiers.items.map(row=>row.identifier),valid);
  assert.equal(result.relations.related_identifiers.invalid_count,malformed.length);
});

test('filtered DataCite results omit wrong or missing resource types and count them as partial',async()=>{
  const record=(doi,title,resourceTypeGeneral)=>({id:doi,type:'dois',attributes:{doi,state:'findable',
    titles:[{title}],publisher:'Example repository',creators:[{name:'Example Author'}],publicationYear:2026,
    ...(resourceTypeGeneral?{types:{resourceTypeGeneral}}:{})}});
  const data=[
    record('10.1234/dataset','Climate observations','Dataset'),
    record('10.1234/software','Climate analysis software','Software'),
    record('10.1234/unknown','Climate metadata',undefined),
  ];
  const c=reader(async url=>{
    assert.equal(url.searchParams.get('resource-type-id'),'dataset');
    return {meta:{total:3},data};
  });
  const result=await c.searchPapers({query:'climate',source:'datacite',limit:3,datacite_resource_type:'dataset'});
  assert.equal(result.status,'partial');
  assert.equal(result.sources[0].status,'partial');
  assert.equal(result.sources[0].records_returned,1);
  assert.equal(result.sources[0].omitted_count,2);
  assert.deepEqual(result.groups.map(group=>group.ids.doi),['10.1234/dataset']);
  assert.equal(result.groups[0].records[0].resource_type,'Dataset');
});

test('PMCID lookup requires an exact Europe PMC MED link and reports the matched PMCID',async()=>{
  const a=reader(async url=>{
    assert.equal(url.searchParams.get('query'),'PMCID:PMC123 AND SRC:MED');
    return ep([{...med,pmcid:'PMC123'}]);
  });
  const status=await a.getPaper({id:'pmc123'});
  assert.equal(status.status,'ok');
  assert.deepEqual(status.record.ids,{pmid:'42',pmcid:'PMC123',doi});
  const wrong=reader(async()=>ep([{...med,pmcid:'PMC456'}]));
  assert.equal((await wrong.getPaper({id:'PMC123'})).error.kind,'identity_mismatch');
});

test('Europe PMC relations are opt-in and partial failures retain the exact paper record',async()=>{
  const requests=[];
  const c=reader(async url=>{
    requests.push(url.pathname);
    if(url.pathname.endsWith('/search'))return ep([med]);
    assert.equal(url.searchParams.get('pageSize'),'2');
    if(url.pathname.endsWith('/references'))return {hitCount:0,referenceList:{reference:[]}};
    throw new ReaderError('upstream_denied','Restricted',403);
  });
  const exact=await c.getPaper({id:'42'});
  assert.equal(exact.relations,undefined);
  assert.equal(requests.length,1);
  const result=await c.getPaper({id:'42',include_references:true,include_citations:true,citation_limit:2});
  assert.equal(result.status,'partial');
  assert.equal(result.record.ids.pmid,'42');
  assert.equal(result.relations.references.status,'empty');
  assert.equal(result.relations.citations.error.upstream_status,403);
  assert.deepEqual(requests.slice(2),['/europepmc/webservices/rest/MED/42/references','/europepmc/webservices/rest/MED/42/citations']);
  assert.equal((await c.getPaper({id:doi,include_citations:true})).error.kind,'invalid_input');
});

test('OpenAlex search reads bounded metadata, including conference works without a DOI',async()=>{
  const client=reader(async url=>{
    assert.equal(url.origin+url.pathname,'https://api.openalex.org/works');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      search:'synthetic & title',page:'1',per_page:'2',
      select:'id,doi,title,publication_year,primary_location,type,cited_by_count,authorships,is_retracted',
    });
    return {meta:{count:2},results:[
      {id:'https://openalex.org/W123',doi:'https://doi.org/'+doi,title:'A synthetic work',
        primary_location:{source:{type:'conference',display_name:'Fixture Conference'}},publication_year:2020,
        type:'article',cited_by_count:0,authorships:[{author:{display_name:'Fixture Author'}}],
        is_retracted:false,abstract_inverted_index:{private:[1]}},
      {id:'https://openalex.org/W456',doi:null,title:'No DOI',is_retracted:true},
    ]};
  });
  const out=await client.searchPapers({query:'synthetic & title',source:'openalex',limit:2});
  assert.equal(out.status,'ok');
  assert.equal(out.sources[0].source,'openalex');
  const [first,second]=out.groups.map(group=>group.records[0]);
  assert.equal(first.source_url,'https://openalex.org/W123');
  assert.deepEqual(first.ids,{doi,pmid:null});
  assert.equal(first.venue,'Fixture Conference');
  assert.equal(first.journal,null);
  assert.deepEqual(first.authors,['Fixture Author']);
  assert.deepEqual(first.publication_dates,[{kind:'publication_year',parts:[2020]}]);
  assert.equal(first.cited_by_count,0);
  assert.equal(first.editorial.status,'unknown');
  assert.equal(second.ids.doi,null);
  assert.equal(second.editorial.status,'retracted');
  assert.ok(!JSON.stringify(out).includes('abstract_inverted_index'));
});

test('OpenAlex distinguishes empty and incomplete pages, bad identity and throttling',async()=>{
  const run=async response=>reader(async()=>{
    if(response instanceof Error)throw response;
    return response;
  }).searchPapers({query:'fixture',source:'openalex'});
  assert.equal((await run({meta:{count:0},results:[]})).status,'empty');
  assert.equal((await run({meta:{count:2},results:[]})).status,'partial');
  for(const results of [[],[{id:'https://openalex.org/W123'}]]){
    const limited=await reader(async()=>({meta:{count:results.length,timed_out:true},results}))
      .searchPapers({query:'fixture',source:'openalex',limit:1});
    assert.equal(limited.status,'partial');
    assert.equal(limited.sources[0].status,'partial');
    assert.equal(limited.sources[0].provider_timed_out,true);
    assert.equal(limited.sources[0].total,results.length);
    assert.equal(limited.groups.length,results.length);
  }
  const wrong=await run({meta:{count:1},results:[{id:'https://example.org/W123'}]});
  assert.equal(wrong.error.kind,'invalid_upstream_response');
  const throttled=await run(new ReaderError('rate_limited','Limit reached.',429));
  assert.deepEqual(throttled.error,{kind:'rate_limited',message:'Limit reached.',upstream_status:429});
});

test('recognizes Crossmark update types in the opt-in observation and retains notice direction',async()=>{
  for(const [type,kind,state] of [
    ['corrigendum','correction','corrected'],['withdrawal','withdrawal','withdrawn'],
    ['partial_retraction','partial_retraction','partially_retracted'],['removal','removal','removed'],
    ['new_version','new_version','unknown'],
  ]){
    const c=statusReader(async url=>{
      if(url.hostname==='api.openalex.org')throw new ReaderError('not_found','Unknown work.',404);
      return {status:'ok',message:{DOI:doi,
        'updated-by':[{type,DOI:'10.1234/notice',source:'publisher',updated:{'date-parts':[[2025,2,29]]}}],
        'update-to':[{type:'retraction',DOI:'10.1234/other',source:'retraction-watch'}]}};
    });
    const optIn=await c.getPaper({id:doi,cross_check_status:true});
    assert.equal(optIn.status,'partial');
    assert.equal(optIn.error,undefined);
    assert.equal(optIn.sources[0].editorial.status,state);
    assert.deepEqual(optIn.sources[0].editorial.notices.map(n=>[n.kind,n.type,n.direction,n.doi,n.source,n.notice_date]),[
      [kind,type,'about_record','10.1234/notice','publisher',null],
      ['retraction','retraction','issued_by_record','10.1234/other','retraction-watch',null],
    ]);
    assert.equal(optIn.sources[0].metadata_deposited_date,null);
    assert.equal((await c.getPaper({id:doi})).record.editorial.status,'unknown');
  }
});

test('all missing editorial observations report root not_found',async()=>{
  const c=statusReader(async()=>{throw new ReaderError('not_found','Unknown work.',404);});
  const result=await c.getPaper({id:doi,cross_check_status:true});
  assert.equal(result.status,'not_found');
  assert.equal(result.error.kind,'not_found');
  assert.deepEqual(result.sources.map(s=>s.error.kind),['not_found','not_found']);
});

test('Crossref references expose bounded deposited DOI evidence without following or quoting it',async()=>{
  let calls=0;
  const c=reader(async url=>{
    calls++;
    assert.equal(url.href,'https://api.crossref.org/works/'+doi);
    return {status:'ok',message:{...crossref,'reference-count':20,'is-referenced-by-count':500,
      reference:[...Array.from({length:11},(_,i)=>({DOI:'10.1234/Ref.'+i,...(i===0?{'doi-asserted-by':'publisher'}:{})})),
        {DOI:'10.1234/ref.0','doi-asserted-by':'crossref'},{unstructured:'Synthetic unpublished reference text'},{DOI:'https://example.invalid/'},null]}};
  });
  const out=await c.getPaper({id:doi,include_deposited_references:true});
  assert.equal(calls,1);
  assert.equal(out.status,'partial');
  const rel=out.relations.deposited_references;
  assert.equal(rel.direction,'outgoing');
  assert.equal(rel.source_url,'https://api.crossref.org/works/'+doi);
  assert.equal(rel.doi,doi);
  assert.deepEqual([rel.provider_reported_count,rel.records_received,rel.unlisted_records],[20,15,5]);
  assert.deepEqual([rel.missing_doi_rows,rel.invalid_rows,rel.duplicate_doi_rows],[1,2,1]);
  assert.equal(rel.unique_doi_count,11);
  assert.equal(rel.truncated,true);
  assert.equal(rel.references.length,10);
  assert.deepEqual(rel.references[0],{doi:'10.1234/ref.0',doi_url:'https://doi.org/10.1234/ref.0',
    doi_asserted_by:['publisher','crossref']});
  assert.deepEqual(rel.references[1].doi_asserted_by,['unknown']);
  assert.ok(!JSON.stringify(out).includes('Synthetic unpublished reference text'));
  assert.equal((await c.getPaper({id:doi})).relations,undefined);
});

test('Crossref reference absence and malformed data differ from reported zero',async()=>{
  for(const [reference,count,status] of [[undefined,undefined,'missing'],[undefined,0,'empty'],
    [[],2,'partial'],[{},0,'invalid'],[[{DOI:'10.1234/b'}],1,'ok']]){
    const c=reader(async()=>({status:'ok',message:{...crossref,...(reference===undefined?{}:{reference}),'reference-count':count}}));
    const out=await c.getPaper({id:doi,include_deposited_references:true});
    assert.equal(out.relations.deposited_references.status,status);
    assert.equal(out.status,['ok','empty'].includes(status)?'ok':'partial');
  }
  const wrong=reader(async()=>({status:'ok',message:{DOI:'10.1234/other',reference:[]}}));
  assert.equal((await wrong.getPaper({id:doi,include_deposited_references:true})).error.kind,'identity_mismatch');
  assert.equal((await wrong.getPaper({id:doi,source:'datacite',include_deposited_references:true})).error.kind,'invalid_input');
  assert.equal((await wrong.getPaper({id:doi,cross_check_status:true,include_deposited_references:true})).error.kind,'invalid_input');
});

test('uses only supported Crossref retractions and retains both directions of a disputed pair',async()=>{
  const article='10.1234/article';
  const notice='10.1234/notice';
  const separate='10.1234/second-notice';
  const retraction=(DOI,source='publisher')=>({DOI,type:'retraction',source});
  const correction={DOI:separate,type:'correction',source:'publisher'};
  const cases=[
    ['ordinary notice',notice,'Retraction of an article',[],[retraction(article)],'unknown'],
    ['retracted notice',notice,'Retraction of an article',[retraction(separate)],[retraction(article)],'retracted'],
    ['publisher retraction',article,'An article',[retraction(notice)],[],'retracted'],
    ['Retraction Watch retraction',article,'An article',[retraction(notice,'retraction-watch')],[],'retracted'],
    ['mirrored publisher evidence',notice,'Retraction of an article',[retraction(article)],[retraction(article)],'unknown'],
    ['mirrored Retraction Watch evidence',article,'An article',[retraction(notice,'retraction-watch')],[retraction(notice)],'unknown'],
    ['mirrored disclosures and lower-priority correction',article,'An article',[retraction(notice),correction],[retraction(notice)],'unknown'],
    ['mirrored DOI and publisher title marker',article,'RETRACTED: An article',[retraction(notice,'retraction-watch')],[retraction(notice.toUpperCase())],'retracted'],
    ['outgoing notice with mirrored DOI and independent incoming DOI',notice,'Retraction of an article',[retraction(article),retraction(separate)],[retraction(article)],'retracted'],
    ['publisher title marker without relationship',article,'RETRACTED: An article',[],[],'unknown'],
    ['missing DOI with publisher title marker',article,'RETRACTED: An article',[retraction(undefined)],[],'unknown'],
    ['malformed DOI',article,'An article',[retraction('bad-doi')],[],'unknown'],
    ['self DOI',article,'An article',[retraction(article.toUpperCase())],[],'unknown'],
    ['ordinary correction',article,'An article',[correction],[],'corrected'],
  ];
  for(const [name,id,title,incoming,outgoing,expected] of cases){
    const c=statusReader(async url=>{
      if(url.hostname==='api.openalex.org'){
        return {id:'https://openalex.org/W123',doi:'https://doi.org/'+id,is_retracted:false};
      }
      return {status:'ok',message:{DOI:id,title:[title],'updated-by':incoming,'update-to':outgoing}};
    });
    const ordinary=(await c.getPaper({id})).record.editorial;
    const checked=(await c.getPaper({id,cross_check_status:true})).sources;
    assert.equal(ordinary.status,expected,name);
    assert.equal(checked[0].editorial.status,expected,name);
    assert.equal(checked[1].editorial.status,'unknown',name);
    assert.equal(checked[1].is_retracted,false,name);
    assert.deepEqual(checked[0].editorial.notices.map(({direction,doi,source})=>[direction,doi,source]),[
      ...incoming.map(row=>['about_record',row.DOI?.startsWith('10.')?row.DOI.toLowerCase():null,row.source]),
      ...outgoing.map(row=>['issued_by_record',row.DOI.toLowerCase(),row.source]),
    ],name);
  }
});

test('an independent OpenAlex flag does not turn a disputed Crossref pair into a confirmed claim',async()=>{
  const retraction={type:'retraction',DOI:'10.1234/other',source:'publisher'};
  const c=statusReader(async url=>{
    if(url.hostname==='api.openalex.org'){
      return {id:'https://openalex.org/W123',doi:'https://doi.org/'+doi,is_retracted:true};
    }
    return {status:'ok',message:{DOI:doi,'updated-by':[retraction],'update-to':[retraction]}};
  });
  const result=await c.getPaper({id:doi,cross_check_status:true});
  assert.deepEqual(result.sources.map(s=>[s.source,s.editorial.status]),[
    ['crossref','unknown'],['openalex','retracted'],
  ]);
});
