import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ReaderError} from '../network.mjs';
import {readWikipediaPage,searchWikipedia} from '../wikipedia.mjs';

const userAgent='ResearchHubMCP-Wikipedia/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const wikidataUserAgent='ResearchHubMCP-Wikidata/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const searchRow=(overrides={})=>({id:5024887,key:'Solar_eclipse',title:'Solar eclipse',
  excerpt:'<span class="searchmatch">Solar eclipse</span> fixture excerpt',
  description:'A synthetic short description.',
  thumbnail:{url:'https://upload.wikimedia.org/example.jpg'},...overrides});
const barePage=(overrides={})=>({id:5024887,key:'Solar_eclipse',title:'Solar eclipse',
  latest:{id:1385612665,timestamp:'2026-11-14T06:01:30Z'},content_model:'wikitext',
  license:{url:'https://creativecommons.org/licenses/by-sa/4.0/deed.en',
    title:'Creative Commons Attribution-Share Alike 4.0'},
  html_url:'https://en.wikipedia.org/w/rest.php/v1/page/Solar_eclipse/html',
  source:'Unbounded article body must not be returned.',...overrides});
const pageLinkData=({qid='Q123',revisionId=1385612665,title='Solar eclipse',pageId=5024887,namespace=0}={})=>({
  query:{pages:[{pageid:pageId,ns:namespace,title,...(qid?{pageprops:{wikibase_item:qid}}:{}),
    revisions:[{revid:revisionId,timestamp:'2026-11-14T06:01:30Z'}]}]},
});
const entityData=({qid='Q123',title='Solar eclipse',site='enwiki',revisionId=2400}={})=>({success:1,
  entities:{[qid]:{id:qid,type:'item',lastrevid:revisionId,
    sitelinks:{[site]:{site,title}}}},
});

test('searches the documented endpoint with a bounded page and contact-bearing User-Agent',async()=>{
  const result=await searchWikipedia({query:'solar eclipse',language:'en',limit:3},async(url,options)=>{
    assert.equal(url.protocol,'https:');
    assert.equal(url.hostname,'en.wikipedia.org');
    assert.equal(url.pathname,'/w/rest.php/v1/search/page');
    assert.deepEqual(Object.fromEntries(url.searchParams),{q:'solar eclipse',limit:'3'});
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.userAgent,userAgent);
    return {pages:[searchRow()]};
  });
  assert.equal(result.status,'ok');
  assert.equal(result.provider,'wikipedia');
  assert.equal(result.limit_reached,false);
  assert.equal(result.returned_count,1);
  assert.deepEqual(result.results,[{page_id:5024887,title:'Solar eclipse',
    source_url:'https://en.wikipedia.org/wiki/Solar_eclipse',description:{text:'A synthetic short description.',
      source:'wikipedia_search_api',license:null}}]);
  assert.equal(JSON.stringify(result).includes('fixture excerpt'),false);
  assert.equal(JSON.stringify(result).includes('upload.wikimedia.org'),false);
  assert.ok(Number.isFinite(Date.parse(result.retrieved_at)));
});

test('keeps empty, truncated and partially invalid search pages distinct',async()=>{
  const empty=await searchWikipedia({query:'no matching fixture'},async()=>({pages:[]}));
  assert.equal(empty.status,'empty');
  assert.deepEqual(empty.results,[]);

  const undescribed=await searchWikipedia({query:'fixture'},async()=>({pages:[searchRow({description:''})]}));
  assert.equal(undescribed.status,'ok');
  assert.equal(undescribed.results[0].description,null);

  const partial=await searchWikipedia({query:'fixture',limit:1},async()=>({pages:[
    searchRow(),searchRow({id:0}),searchRow({id:5024888,key:'Second_fixture',title:'Second fixture'}),
  ]}));
  assert.equal(partial.status,'partial');
  assert.equal(partial.candidate_count,3);
  assert.equal(partial.returned_count,1);
  assert.equal(partial.invalid_count,1);
  assert.equal(partial.limit_reached,true);
  assert.equal(partial.truncated,true);
  assert.equal(partial.results.length,1);
});

test('reads only page metadata and preserves the latest revision and page license',async()=>{
  const result=await readWikipediaPage({title:'日本語のページ',language:'ja'},async(url,options)=>{
    assert.equal(url.hostname,'ja.wikipedia.org');
    assert.equal(url.pathname,'/w/rest.php/v1/page/%E6%97%A5%E6%9C%AC%E8%AA%9E%E3%81%AE%E3%83%9A%E3%83%BC%E3%82%B8/bare');
    assert.equal(options.userAgent,userAgent);
    return barePage({key:'日本語のページ',title:'日本語のページ'});
  });
  assert.equal(result.status,'ok');
  assert.equal(result.source_url,'https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC%E8%AA%9E%E3%81%AE%E3%83%9A%E3%83%BC%E3%82%B8');
  assert.deepEqual(result.latest_revision,{id:1385612665,timestamp:'2026-11-14T06:01:30Z'});
  assert.deepEqual(result.license,{title:'Creative Commons Attribution-Share Alike 4.0',
    url:'https://creativecommons.org/licenses/by-sa/4.0/deed.en'});
  assert.equal(result.content_model,'wikitext');
  assert.equal(result.page_key,'日本語のページ');
  assert.equal('html_url' in result,false);
  assert.equal('source' in result,false);
  assert.equal('wikidata_linkage' in result,false);

  const canonicalized=await readWikipediaPage({title:'solar eclipse'},async url=>{
    assert.equal(url.pathname,'/w/rest.php/v1/page/Solar_eclipse/bare');
    return barePage();
  });
  assert.equal(canonicalized.status,'ok');
  assert.equal(canonicalized.page_key,'Solar_eclipse');
});

test('opts into a bidirectionally checked QID for a stable current page revision',async()=>{
  const calls=[];
  const result=await readWikipediaPage({title:'Solar eclipse',include_wikidata_linkage:true},async(url,options)=>{
    calls.push(url);
    assert.ok(options.signal instanceof AbortSignal);
    if(url.hostname==='en.wikipedia.org'&&url.pathname.endsWith('/bare')){
      assert.equal(options.userAgent,userAgent);
      return barePage();
    }
    if(url.hostname==='en.wikipedia.org'&&url.pathname==='/w/api.php'){
      assert.equal(options.userAgent,userAgent);
      assert.deepEqual(Object.fromEntries(url.searchParams),{
        action:'query',titles:'Solar eclipse',prop:'pageprops|revisions',ppprop:'wikibase_item',
        rvprop:'ids|timestamp',rvlimit:'1',format:'json',formatversion:'2',
      });
      return pageLinkData();
    }
    assert.equal(url.hostname,'www.wikidata.org');
    assert.equal(url.pathname,'/w/api.php');
    assert.equal(options.userAgent,wikidataUserAgent);
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      action:'wbgetentities',ids:'Q123',props:'info|sitelinks',sitefilter:'enwiki',format:'json',formatversion:'2',
    });
    return entityData({title:'Solar_eclipse'});
  });
  assert.equal(result.status,'ok');
  assert.equal(calls.length,4);
  assert.equal(result.wikidata_linkage.status,'verified');
  assert.equal(result.wikidata_linkage.scope,'stable_current_page_observation');
  assert.equal(result.wikidata_linkage.qid,'Q123');
  assert.deepEqual(result.wikidata_linkage.wikipedia_revision,{id:1385612665,
    source_url:'https://en.wikipedia.org/w/index.php?oldid=1385612665'});
  assert.deepEqual(result.wikidata_linkage.wikidata_revision,{id:2400,
    source_url:'https://www.wikidata.org/w/index.php?oldid=2400'});
  assert.deepEqual(result.wikidata_linkage.sitelink,{site:'enwiki',title:'Solar_eclipse'});
  assert.deepEqual(result.wikidata_linkage.evidence,{pageprops_and_latest_revision_observed_together:true,
    sitelink_matches_page:true,page_state_unchanged_on_recheck:true});
});

test('reports current-page movement, missing items and one-way sitelinks as partial',async()=>{
  let pageReads=0;
  const moved=await readWikipediaPage({title:'Solar eclipse',include_wikidata_linkage:true},async url=>{
    if(url.pathname.endsWith('/bare'))return barePage();
    if(url.hostname==='www.wikidata.org')return entityData();
    pageReads++;
    return pageLinkData({revisionId:pageReads===1?1385612665:1385612666});
  });
  assert.equal(moved.status,'partial');
  assert.equal(moved.wikidata_linkage.status,'unavailable');
  assert.equal(moved.wikidata_linkage.reason,'page_changed');

  const noItem=await readWikipediaPage({title:'Solar eclipse',include_wikidata_linkage:true},async url=>
    url.pathname.endsWith('/bare')?barePage():pageLinkData({qid:null}));
  assert.equal(noItem.status,'partial');
  assert.equal(noItem.wikidata_linkage.reason,'no_item');

  const wrongSitelink=await readWikipediaPage({title:'Solar eclipse',include_wikidata_linkage:true},async url=>{
    if(url.pathname.endsWith('/bare'))return barePage();
    if(url.hostname==='www.wikidata.org')return entityData({title:'Lunar eclipse'});
    return pageLinkData();
  });
  assert.equal(wrongSitelink.status,'partial');
  assert.equal(wrongSitelink.wikidata_linkage.reason,'sitelink_mismatch');
  assert.equal(wrongSitelink.wikidata_linkage.qid,undefined);

  const category=await readWikipediaPage({title:'Category:Solar eclipse',include_wikidata_linkage:true},async url=>{
    if(url.pathname.endsWith('/bare'))return barePage({key:'Category:Solar_eclipse',title:'Category:Solar eclipse'});
    return pageLinkData({title:'Category:Solar eclipse',namespace:14});
  });
  assert.equal(category.status,'partial');
  assert.equal(category.wikidata_linkage.reason,'unsupported_namespace');
});

test('does not expose upstream error text when optional Wikidata verification fails',async()=>{
  const result=await readWikipediaPage({title:'Solar eclipse',include_wikidata_linkage:true},async url=>{
    if(url.pathname.endsWith('/bare'))return barePage();
    if(url.hostname==='www.wikidata.org')throw new ReaderError('rate_limited','private fixture response',429);
    return pageLinkData();
  });
  assert.equal(result.status,'partial');
  assert.equal(result.wikidata_linkage.reason,'upstream_error');
  assert.deepEqual(result.wikidata_linkage.error,{kind:'rate_limited',
    message:'A source rate limited the request.',upstream_status:429});
  assert.equal(JSON.stringify(result).includes('private fixture response'),false);
});

test('rejects unsupported hosts, credential-like inputs and out-of-range limits without a request',async()=>{
  let calls=0;
  const json=async()=>{calls++;return {pages:[]};};
  for(const args of [
    {query:'valid topic',language:'fr'},
    {query:'valid topic',limit:11},
    {query:'api_key=fixture-only-value'},
  ]){
    const result=await searchWikipedia(args,json);
    assert.equal(result.status,'error');
    assert.equal(result.error.kind,'invalid_input');
  }
  const page=await readWikipediaPage({title:'token: fixture-only-value'},json);
  assert.equal(page.error.kind,'invalid_input');
  const invalidLinkage=await readWikipediaPage({title:'Solar eclipse',include_wikidata_linkage:'yes'},json);
  assert.equal(invalidLinkage.error.kind,'invalid_input');
  assert.equal(calls,0);
});

test('returns sanitized structured provider failures without upstream response text',async()=>{
  const throttled=await searchWikipedia({query:'fixture'},async()=>{
    throw new ReaderError('rate_limited','upstream body containing private fixture text',429);
  });
  assert.deepEqual(throttled.error,{kind:'rate_limited',message:'Wikipedia rate limited this request.',upstream_status:429});
  assert.equal(JSON.stringify(throttled).includes('private fixture text'),false);

  const absent=await readWikipediaPage({title:'Missing fixture'},async()=>{
    throw new ReaderError('not_found','untrusted upstream message',404);
  });
  assert.deepEqual(absent.error,{kind:'not_found',message:'Wikipedia did not find this page.',upstream_status:404});
  assert.equal(JSON.stringify(absent).includes('untrusted upstream'),false);
});

test('rejects malformed page metadata and unsafe license URLs',async()=>{
  const malformed=await readWikipediaPage({title:'Solar eclipse'},async()=>barePage({
    latest:{id:1385612665,timestamp:'2026-02-31T06:01:30Z'},
  }));
  assert.equal(malformed.status,'error');
  assert.equal(malformed.error.kind,'invalid_upstream_response');

  const unsafe=await readWikipediaPage({title:'Solar eclipse'},async()=>barePage({
    license:{title:'Example license',url:'http://example.invalid/license'},
  }));
  assert.equal(unsafe.error.kind,'invalid_upstream_response');

  const mismatch=await readWikipediaPage({title:'Solar eclipse'},async()=>barePage({
    key:'Lunar_eclipse',title:'Lunar eclipse',
  }));
  assert.equal(mismatch.status,'error');
  assert.equal(mismatch.error.kind,'identity_mismatch');
  assert.equal(JSON.stringify(mismatch).includes('Lunar eclipse'),false);
});


test('reads only the official lead section for the exact licensed revision',async()=>{
  const sample={id:42,key:'Solar_eclipse',title:'Solar eclipse',latest:{id:88,timestamp:'2026-12-06T12:00:00Z'},
    content_model:'wikitext',license:{title:'CC BY-SA 4.0',url:'https://creativecommons.org/licenses/by-sa/4.0/'}};
  const calls=[];
  const out=await readWikipediaPage({title:'Solar eclipse',include_excerpt:true},async(request,options)=>{
    calls.push(request);
    assert.equal(request.hostname,'en.wikipedia.org');
    assert.match(options.userAgent,/ke-1t\/research-hub-mcp/);
    assert.ok(options.signal instanceof AbortSignal);
    if(request.pathname==='/w/rest.php/v1/page/Solar_eclipse/bare')return sample;
    assert.equal(request.pathname,'/w/api.php');
    assert.deepEqual(Object.fromEntries(request.searchParams),{
      action:'parse',oldid:'88',section:'0',prop:'text|revid',format:'json',formatversion:'2',
    });
    return {parse:{title:'Solar eclipse',pageid:42,revid:88,text:
      '<div class="mw-parser-output"><section data-mw-section-id="0"><p>Synthetic lead with <b>attribution</b>'+
      '<sup class="reference">[1]</sup>.</p><p>Second lead paragraph.</p>'+
      '<figure><p>Do not include this image caption</p></figure></section>'+
      '<section data-mw-section-id="1"><p>Do not include later sections</p></section></div>'}};
  });
  assert.equal(out.status,'ok');
  assert.equal(out.excerpt.text,'Synthetic lead with attribution.\n\nSecond lead paragraph.');
  assert.equal(out.excerpt.source_url,'https://en.wikipedia.org/w/index.php?oldid=88');
  assert.equal(out.excerpt.attribution.license.url,sample.license.url);
  assert.equal(new URL(out.excerpt.attribution.contributors_url).searchParams.get('action'),'history');
  assert.equal(calls.length,2);
  assert.equal(JSON.stringify(out).includes('Do not include later sections'),false);
  assert.equal(JSON.stringify(out).includes('Do not include this image caption'),false);
  let restrictedCalls=0;
  const restricted=await readWikipediaPage({title:'Solar eclipse',include_excerpt:true},async()=>{
    restrictedCalls++;
    return {...sample,license:{title:'Unrecognized license',url:'https://example.org/license'}};
  });
  assert.equal(restricted.status,'partial');
  assert.equal(restricted.excerpt,null);
  assert.equal(restricted.latest_revision.id,88);
  assert.equal(restrictedCalls,1);

  const long=await readWikipediaPage({title:'Solar eclipse',include_excerpt:true},async request=>
    request.pathname.endsWith('/bare')?sample:{parse:{title:'Solar eclipse',pageid:42,revid:88,
      text:`<p>${'Bounded lead. '.repeat(100)}</p>`}});
  assert.equal(long.status,'ok');
  assert.equal(long.excerpt.text.length,1000);
  assert.equal(long.excerpt.truncated,true);
});

test('requires parse identity to match the exact page and revision without retrying another representation',async()=>{
  for(const [overrides,kind] of [
    [{title:'Another title'},'identity_mismatch'],
    [{pageid:43},'identity_mismatch'],
    [{revid:89},'identity_mismatch'],
    [{revid:undefined},'invalid_upstream_response'],
  ]){
    let calls=0;
    const result=await readWikipediaPage({title:'Solar eclipse',include_excerpt:true},async request=>{
      calls++;
      if(request.pathname.endsWith('/bare'))return barePage({id:42,key:'Solar_eclipse',title:'Solar eclipse',
        latest:{id:88,timestamp:'2026-12-06T12:00:00Z'}});
      return {parse:{title:'Solar eclipse',pageid:42,revid:88,text:'<p>Bounded lead</p>',...overrides}};
    });
    assert.equal(result.status,'error');
    assert.equal(result.error.kind,kind);
    assert.equal(calls,2);
    assert.equal(JSON.stringify(result).includes('Another title'),false);
  }
});

test('omits rendered heading sections and parser diagnostics from the lead',async()=>{
  const run=text=>readWikipediaPage({title:'Solar eclipse',include_excerpt:true},async request=>{
    if(request.pathname.endsWith('/bare'))return barePage({id:42,latest:{id:88,timestamp:'2026-12-06T12:00:00Z'}});
    return {parse:{title:'Solar eclipse',pageid:42,revid:88,text}};
  });
  const heading='<div class="mw-heading mw-heading2"><h2>Transcluded heading</h2></div><p>Section text</p>';
  const result=await run('<div class="mw-parser-output"><p>Lead<span class="mw-ext-cite-error">Fixture citation error</span>.</p>'+
    '<p class="error">Fixture parser diagnostic</p>'+heading+'</div>');
  assert.equal(result.excerpt.text,'Lead.');
  const missing=await run('<div class="mw-parser-output">'+heading+'</div>');
  assert.equal(missing.status,'partial');
  assert.equal(missing.excerpt,null);
});

test('keeps the Japanese excerpt request on the fixed Japanese Wikipedia host',async()=>{
  const sample={id:123,key:'日食',title:'日食',latest:{id:99,timestamp:'2026-12-06T12:00:00Z'},
    content_model:'wikitext',license:{title:'CC BY-SA 4.0',url:'https://creativecommons.org/licenses/by-sa/4.0/'}};
  const result=await readWikipediaPage({title:'日食',language:'ja',include_excerpt:true},async request=>{
    assert.equal(request.hostname,'ja.wikipedia.org');
    if(request.pathname.endsWith('/bare'))return sample;
    assert.equal(request.pathname,'/w/api.php');
    assert.equal(request.searchParams.get('oldid'),'99');
    assert.equal(request.searchParams.get('section'),'0');
    return {parse:{title:'日食',pageid:123,revid:99,text:'<p>日の食</p>'}};
  });
  assert.equal(result.status,'ok');
  assert.equal(result.excerpt.source_url,'https://ja.wikipedia.org/w/index.php?oldid=99');
});


test('preserves question marks in verified page names without creating query parameters',async()=>{
  const page={id:99,title:'What Is Life?',key:'What_Is_Life?'};
  const search=await searchWikipedia({query:'What Is Life?'},async()=>({pages:[searchRow(page)]}));
  assert.equal(search.results[0].source_url,'https://en.wikipedia.org/wiki/What_Is_Life%3F');
  const detail=await readWikipediaPage({title:'what Is Life?'},async url=>{
    assert.equal(url.pathname,'/w/rest.php/v1/page/What_Is_Life%3F/bare');
    assert.equal(url.search,'');
    return barePage(page);
  });
  assert.equal(detail.status,'ok');
  assert.equal(detail.page_id,99);
});

test('preserves an exact non-ASCII title without applying Unicode title casing',async()=>{
  const title='თბილისი';
  const result=await readWikipediaPage({title,language:'en'},async url=>{
    assert.equal(url.pathname,`/w/rest.php/v1/page/${encodeURIComponent(title)}/bare`);
    return barePage({id:99,key:title,title});
  });
  assert.equal(result.status,'ok');
  assert.equal(result.page_key,title);
});


test('uses one same-origin MediaWiki title normalization under the original deadline',async()=>{
  const canonical='/w/rest.php/v1/page/%C3%89mile_Zola/bare';
  const urls=[];
  let signal;
  const result=await readWikipediaPage({title:'émile Zola',include_excerpt:true},async(url,options)=>{
    urls.push(url.href);
    if(urls.length===1){
      signal=options.signal;
      throw options.mapRedirect(301,canonical);
    }
    assert.equal(options.signal,signal);
    assert.equal(options.mapRedirect,undefined);
    if(urls.length===2){
      assert.equal(url.pathname,canonical);
      return barePage({key:'Émile_Zola',title:'Émile Zola'});
    }
    assert.equal(url.hostname,'en.wikipedia.org');
    assert.equal(url.pathname,'/w/api.php');
    return {parse:{title:'Émile Zola',pageid:5024887,revid:1385612665,text:'<p>Bounded lead</p>'}};
  });
  assert.equal(result.status,'ok');
  assert.equal(result.page_key,'Émile_Zola');
  assert.equal(urls.length,3);
});

test('refuses Wikipedia redirects outside title normalization and verifies the normalized result',async()=>{
  const path='/w/rest.php/v1/page/%C3%89mile_Zola/bare';
  for(const [status,location] of [
    [307,path],
    [301,'https://ja.wikipedia.org'+path],
    [301,'https://name@en.wikipedia.org'+path],
    [301,path+'?unexpected=parameter'],
    [301,path.replace('/bare','/with_html')],
    [301,path.replace('%C3%89','%C3%A9')],
  ]){
    let calls=0;
    const result=await readWikipediaPage({title:'émile Zola'},async(_url,options)=>{
      calls++;
      throw options.mapRedirect(status,location);
    });
    assert.equal(calls,1);
    assert.equal(result.error.kind,'invalid_upstream_response');
  }
  const mismatch=await readWikipediaPage({title:'émile Zola'},async(_url,options)=>{
    if(options.mapRedirect)throw options.mapRedirect(301,path);
    return barePage();
  });
  assert.equal(mismatch.error.kind,'identity_mismatch');
});


test('uses the provider canonical title for normalization in a MediaWiki namespace',async()=>{
  const path='/w/rest.php/v1/page/Category%3APhysics/bare';
  const result=await readWikipediaPage({title:'Category:physics'},async(url,options)=>{
    if(options.mapRedirect)throw options.mapRedirect(301,path);
    assert.equal(url.pathname,path);
    return barePage({key:'Category:Physics',title:'Category:Physics'});
  });
  assert.equal(result.status,'ok');
  assert.equal(result.page_key,'Category:Physics');
});
