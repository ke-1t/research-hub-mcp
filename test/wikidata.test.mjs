import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readWikidataEntity} from '../wikidata.mjs';

const userAgent='ResearchHubMCP-Wikidata/0.1 (https://github.com/ke-1t/research-hub-mcp)';
const entity=(overrides={})=>({id:'Q42',type:'item',lastrevid:1234,modified:'2025-01-03T00:00:00Z',
  labels:{en:{language:'en',value:'Example town'},ja:{language:'ja',value:'例の町'},
    fr:{language:'fr',value:'Example town'}},
  descriptions:{en:{language:'en',value:'A synthetic municipality'},
    ja:{language:'ja',value:'架空の自治体'},fr:{language:'fr',value:'Ville fictive'}},
  sitelinks:{enwiki:{site:'enwiki',title:'Example town',url:'https://en.wikipedia.org/wiki/Example_town',badges:[]},
    jawiki:{site:'jawiki',title:'例の町',url:'https://ja.wikipedia.org/wiki/例の町',badges:[]},
    frwiki:{site:'frwiki',title:'Example town',url:'https://fr.wikipedia.org/wiki/Example_town',badges:[]}},
  claims:{P31:[{mainsnak:{datavalue:{value:'must not escape the adapter'}}}]},...overrides});
const response=(record=entity())=>({success:1,entities:{Q42:record}});

test('reads one exact QID with selected structured fields from the fixed Wikidata API',async()=>{
  const result=await readWikidataEntity({qid:'Q42',languages:['en','ja'],sites:['enwiki','jawiki']},
    async(url,{signal,userAgent:agent})=>{
      assert.equal(url.protocol,'https:');
      assert.equal(url.hostname,'www.wikidata.org');
      assert.equal(url.pathname,'/w/api.php');
      assert.deepEqual(Object.fromEntries(url.searchParams),{
        action:'wbgetentities',ids:'Q42',props:'info|labels|descriptions|sitelinks',languages:'en|ja',
        sitefilter:'enwiki|jawiki',format:'json',formatversion:'2',errorformat:'raw',
      });
      assert.ok(signal instanceof AbortSignal);
      assert.equal(agent,userAgent);
      return response();
    });

  assert.equal(result.source,'wikidata');
  assert.equal(result.status,'ok');
  assert.equal(result.qid,'Q42');
  assert.equal(result.source_url,'https://www.wikidata.org/wiki/Q42');
  assert.equal(result.revision_url,'https://www.wikidata.org/w/index.php?oldid=1234');
  assert.equal(result.modified_at,'2025-01-03T00:00:00Z');
  assert.deepEqual(result.labels,[{language:'en',text:'Example town',truncated:false},
    {language:'ja',text:'例の町',truncated:false}]);
  assert.deepEqual(result.descriptions,[
    {language:'en',text:'A synthetic municipality',truncated:false},
    {language:'ja',text:'架空の自治体',truncated:false},
  ]);
  assert.deepEqual(result.sitelinks,[
    {site:'enwiki',title:'Example town',truncated:false},
    {site:'jawiki',title:'例の町',truncated:false},
  ]);
  assert.deepEqual(result.license,{name:'CC0 1.0 Universal',
    url:'https://creativecommons.org/publicdomain/zero/1.0/'});
  assert.ok(Number.isFinite(Date.parse(result.retrieved_at)));
  assert.equal(JSON.stringify(result).includes('must not escape the adapter'),false);
  assert.equal(JSON.stringify(result).includes('frwiki'),false);
  assert.equal(JSON.stringify(result).includes('en.wikipedia.org'),false);
});

test('clips long labels, descriptions, and sitelink titles and marks the result partial',async()=>{
  const record=entity({labels:{en:{language:'en',value:'L'.repeat(340)}},
    descriptions:{en:{language:'en',value:'D'.repeat(540)}},
    sitelinks:{enwiki:{site:'enwiki',title:'T'.repeat(340),url:'https://example.invalid/not-used'}}});
  const result=await readWikidataEntity({qid:'Q42',languages:['en'],sites:['enwiki']},
    async()=>response(record));
  assert.equal(result.status,'partial');
  assert.equal(result.labels[0].text.length,300);
  assert.equal(result.labels[0].truncated,true);
  assert.equal(result.descriptions[0].text.length,500);
  assert.equal(result.descriptions[0].truncated,true);
  assert.equal(result.sitelinks[0].title.length,300);
  assert.equal(result.sitelinks[0].truncated,true);
  assert.equal(JSON.stringify(result).includes('example.invalid'),false);
});

test('rejects invalid or excessive selectors before making a request',async()=>{
  let calls=0;
  const fetch=async()=>{calls++;return response();};
  for(const input of [
    {qid:'q42'},
    {qid:'Q042'},
    {qid:'Q42',languages:[]},
    {qid:'Q42',languages:['en','en']},
    {qid:'Q42',languages:['en','ja','fr','de','es','it']},
    {qid:'Q42',sites:['enwiki','bad|host']},
    {qid:'Q42',sites:Array.from({length:11},(_,i)=>`wiki${i}`)},
  ]){
    await assert.rejects(readWikidataEntity(input,fetch),{kind:'invalid_input'});
  }
  assert.equal(calls,0);
});

test('distinguishes a missing QID, an identity mismatch, and malformed entity data',async()=>{
  await assert.rejects(readWikidataEntity({qid:'Q42'},async()=>({
    errors:[{code:'no-such-entity',data:{id:'Q42'}}],
  })),{kind:'not_found'});
  await assert.rejects(readWikidataEntity({qid:'Q42'},async()=>({success:1,
    entities:{Q42:{id:'Q42',missing:''}}})),{kind:'not_found'});
  await assert.rejects(readWikidataEntity({qid:'Q42'},async()=>response(entity({id:'Q43'}))),
    {kind:'identity_mismatch'});
  await assert.rejects(readWikidataEntity({qid:'Q42'},async()=>({success:1,entities:{Q42:{
    id:'Q42',type:'item',lastrevid:1234,modified:'2025-01-03T00:00:00Z',labels:{en:'not a language value'},
  }}})),{kind:'invalid_upstream_response'});
  await assert.rejects(readWikidataEntity({qid:'Q42'},async()=>({success:0,entities:{}})),
    {kind:'invalid_upstream_response'});
});

test('distinguishes a selector warning from valid selectors with no value',async()=>{
  await assert.rejects(readWikidataEntity({qid:'Q42',languages:['jp']},async()=>({
    ...response(),warnings:[{code:'unrecognizedvalues',params:[{plaintext:'languages'}],data:{values:['jp']}}],
  })),{kind:'invalid_input'});
  const result=await readWikidataEntity({qid:'Q42',languages:['en','de'],sites:['enwiki','dewiki']},async()=>response());
  assert.equal(result.status,'partial');
  assert.deepEqual(result.missing,{labels:['de'],descriptions:['de'],sitelinks:['dewiki']});
});
