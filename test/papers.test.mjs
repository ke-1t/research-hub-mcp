import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderError } from '../network.mjs';
import { createPaperClient } from '../papers.mjs';

const doi='10.1234/example.1';
const crossref={DOI:doi,title:['A <i>synthetic</i> title'],author:[{given:'Sample',family:'Author'}],
  'container-title':['Example Journal'],'published-online':{'date-parts':[[2025,2]]},
  'update-to':[{type:'retraction',DOI:'10.1234/other'}]};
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
const reader=json=>createPaperClient({json,intervals:{crossref:0,europe_pmc:0}});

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
      return {status:'ok',message:{DOI:doi,'updated-by':[{type:'correction',doi:'10.1234/example.2'}]}};
    }
    assert.equal(url.searchParams.get('query'),'EXT_ID:42 AND SRC:MED');
    return ep([{...med,commentCorrectionList:{commentCorrection:[{type:'Comment in',source:'MED',id:'40'}]}}]);
  });
  const d=await c.getPaper({id:'doi:10.1234/EXAMPLE.1'});
  assert.equal(d.record.editorial.status,'corrected');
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
