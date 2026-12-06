import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLicensedPaper } from '../licensed-paper.mjs';

const ALI='http://www.niso.org/schemas/ali/1.0/';
const XLINK='http://www.w3.org/1999/xlink';
const pmcid='PMC9999999';
const metadata={source:'MED',id:'12345678',pmid:'12345678',pmcid,doi:'10.5555/reproducibility.1',
  title:'Example paper',authorList:{author:[{fullName:'Example author'}]},
  isOpenAccess:'Y',license:'cc by',pubTypeList:{pubType:['Journal Article']}};

function article({id=pmcid,pmid=metadata.id,doi=metadata.doi,licenseUri='https://creativecommons.org/licenses/by/4.0/',
  aliUri=null,aliAttributes='',extUri=null,includeLicenseText=true,body=`<body>
    <p>Opening computer science paragraph.</p>
    <sec><title>Introduction</title>
      <p>Reproducible software has a <italic>documented</italic> workflow.</p>
      <fig><caption><p>FIGURE PRIVATE CONTENT</p></caption></fig>
      <table-wrap><caption><p>TABLE PRIVATE CONTENT</p></caption></table-wrap>
      <p>Equation <inline-formula><mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:mi>FORMULA PRIVATE CONTENT</mml:mi></mml:math></inline-formula> remains prose.</p>
      <supplementary-material><p>SUPPLEMENT PRIVATE CONTENT</p></supplementary-material>
      <disp-quote><p>THIRD-PARTY QUOTE</p></disp-quote>
      <sec><title>Details</title><p>NESTED SECTION PRIVATE CONTENT</p></sec>
    </sec>
    <sec><title>Conclusion</title><p>CONCLUSION PRIVATE CONTENT</p></sec>
  </body>`}={}) {
  const licenseAttr=licenseUri?` xlink:href="${licenseUri}"`:'';
  const licenseRef=aliUri?`<ali:license_ref${aliAttributes}>${aliUri}</ali:license_ref>`:'';
  const extLink=extUri?` <ext-link ext-link-type="uri" xlink:href="${extUri}">License</ext-link>`:'';
  const licenseText=includeLicenseText?`<license-p>Distributed under an attribution license.${extLink}</license-p>`:'';
  return `<?xml version="1.0" encoding="UTF-8"?>
  <article xmlns:ali="${ALI}" xmlns:xlink="${XLINK}">
    <front><article-meta>
      <article-id pub-id-type="pmcid">${id}</article-id>
      ${pmid===null?'':`<article-id pub-id-type="pmid">${pmid}</article-id>`}
      ${doi===null?'':`<article-id pub-id-type="doi">${doi}</article-id>`}
      <permissions><copyright-statement>© Example rights holder</copyright-statement>
      <license${licenseAttr}>${licenseRef}${licenseText}</license></permissions>
    </article-meta></front>
    ${body}
  </article>`;
}

function harness({records=[metadata],hitCount=records.length,xml=article(),xmlStatus=200,xmlType='application/xml; charset=UTF-8'}={}) {
  const calls=[];
  let paced=0;
  const dependencies={
    json:async(url,options)=>{
      calls.push({kind:'json',url,options});
      return {hitCount,resultList:{result:records}};
    },
    bytes:async(url,options)=>{
      calls.push({kind:'bytes',url,options});
      return {status:xmlStatus,type:xmlType,body:Buffer.from(xml)};
    },
    pace:async(signal,request)=>{paced++;return request();},
  };
  return {calls,dependencies,get paced(){return paced;}};
}

async function read(input={},options={}) {
  const h=harness(options);
  const result=await readLicensedPaper({id:pmcid,section:'Introduction',...input},h.dependencies,AbortSignal.timeout(1000));
  return {result,h};
}

test('reads only exact-section paragraphs after metadata and JATS identity/license agreement',async()=>{
  const {result,h}=await read();
  assert.equal(result.status,'ok');
  assert.equal(result.section,'Introduction');
  assert.equal(result.license,'CC BY');
  assert.equal(result.license_uri,'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(result.article_version,null);
  assert.match(result.source_url,/\/PMC\/PMC9999999$/);
  assert.deepEqual(result.authors,['Example author']);
  assert.deepEqual(result.copyright_notices,['© Example rights holder']);
  assert.deepEqual(result.license_notices,['Distributed under an attribution license.']);
  assert.match(result.notes.join(' '),/normalized/);
  assert.equal(result.text,'Reproducible software has a documented workflow.\n\nEquation remains prose.');
  assert.equal(result.truncated,false);
  assert.equal(h.paced,2);
  assert.equal(h.calls[0].url.searchParams.get('query'),`PMCID:${pmcid} AND SRC:MED`);
  assert.equal(h.calls[0].url.searchParams.get('resultType'),'core');
  assert.equal(h.calls[1].url.href,`https://www.ebi.ac.uk/europepmc/webservices/rest/${pmcid}/fullTextXML`);
  assert.match(result.notes.join(' '),/third-party material may have separate rights/);
  for(const omitted of ['FIGURE PRIVATE','TABLE PRIVATE','FORMULA PRIVATE','SUPPLEMENT PRIVATE','NESTED SECTION PRIVATE','CONCLUSION PRIVATE','THIRD-PARTY QUOTE']){
    assert.ok(!JSON.stringify(result).includes(omitted));
  }
});

test('opening returns only body-level paragraphs before the first section',async()=>{
  const {result}=await read({section:'opening'});
  assert.equal(result.status,'ok');
  assert.equal(result.section,'opening');
  assert.equal(result.text,'Opening computer science paragraph.');
  assert.ok(!result.text.includes('Reproducible software'));
});

test('accepts the NISO machine-readable CC BY 4.0 reference',async()=>{
  const {result}=await read({}, {xml:article({licenseUri:null,aliUri:'http://creativecommons.org/licenses/by/4.0/'})});
  assert.equal(result.status,'ok');
  assert.equal(result.license,'CC BY');
  assert.equal(result.license_uri,'https://creativecommons.org/licenses/by/4.0/');
});

test('accepts a CC BY URI linked within the article license paragraph',async()=>{
  const {result}=await read({section:'opening'},{xml:article({licenseUri:null,extUri:'http://creativecommons.org/licenses/by/4.0/'})});
  assert.equal(result.license_uri,'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(result.title,'Example paper');
});

test('rejects Open Access metadata without an article-level machine-readable CC URI',async()=>{
  const {result}=await read({}, {xml:article({licenseUri:null})});
  assert.equal(result.status,'error');
  assert.equal(result.error.kind,'license_unconfirmed');
  assert.ok(!('text' in result));
});

test('omits paragraphs and blocks with their own permissions or quoted attribution',async()=>{
  const xml=article({body:`<body><sec><title>Introduction</title>
    <p>Eligible paragraph.</p>
    <p>Restricted paragraph.<permissions><license license-type="restricted"/></permissions></p>
    <p>Attributed quote. <attrib>Other creator</attrib></p>
    <sec><title>Borrowed</title><permissions><license license-type="restricted"/></permissions>
      <p>Restricted section.</p></sec>
  </sec></body>`});
  assert.equal((await read({},{xml})).result.text,'Eligible paragraph.');
  assert.equal((await read({section:'Borrowed'},{xml})).result.error.kind,'section_unavailable');
});

test('excludes JATS section-level permissions and the entire protected subtree',async()=>{
  const xml=article({body:`<body><sec><title>Introduction</title><p>Eligible paragraph.</p>
    <sec><sec-meta><permissions><license license-type="restricted"/></permissions></sec-meta>
      <title>Protected</title><p>Protected section.</p>
      <sec><title>Protected descendant</title><p>Protected descendant.</p></sec>
    </sec></sec></body>`});
  assert.equal((await read({},{xml})).result.text,'Eligible paragraph.');
  assert.equal((await read({section:'Protected'},{xml})).result.error.kind,'section_unavailable');
  assert.equal((await read({section:'Protected descendant'},{xml})).result.error.kind,'section_not_found');
});

test('reports an upstream time limit without returning or retrying an excerpt',async()=>{
  const h=harness();
  let attempts=0;
  h.dependencies.bytes=async()=>{
    attempts++;
    throw new DOMException('deadline','TimeoutError');
  };
  const result=await readLicensedPaper({id:pmcid,section:'Introduction'},h.dependencies);
  assert.equal(result.error.kind,'timeout');
  assert.ok(!('text' in result));
  assert.equal(attempts,1);
});

test('rejects non-OA, restrictive, and ambiguous metadata licenses',async t=>{
  const cases=[
    ['non-OA flag',{...metadata,isOpenAccess:'N'}],
    ['CC BY-NC',{...metadata,license:'cc by-nc'}],
    ['CC0 outside the supported license',{...metadata,license:'cc0'}],
    ['ambiguous CC token',{...metadata,license:'cc'}],
    ['version text outside the explicit metadata contract',{...metadata,license:'cc by 4.0'}],
  ];
  for(const [name,record] of cases){
    await t.test(name,async()=>{
      const {result}=await read({}, {records:[record]});
      assert.equal(result.status,'error');
      assert.equal(result.error.kind,'license_unconfirmed');
      assert.ok(!('text' in result));
    });
  }
});

test('rejects retractions and duplicate or mismatched Europe PMC records',async t=>{
  const cases=[
    ['retraction notice',{records:[{...metadata,commentCorrectionList:{commentCorrection:[{type:'Retraction in'}]}}]},'retracted'],
    ['duplicate records',{records:[metadata,metadata]},'identity_mismatch'],
    ['wrong PMCID',{records:[{...metadata,pmcid:'PMC9999998'}]},'identity_mismatch'],
    ['wrong source',{records:[{...metadata,source:'PMC'}]},'identity_mismatch'],
    ['conflicting PMID',{records:[{...metadata,id:'87654321'}]},'identity_mismatch'],
  ];
  for(const [name,options,kind] of cases){
    await t.test(name,async()=>{
      const {result}=await read({},options);
      assert.equal(result.status,'error');
      assert.equal(result.error.kind,kind);
      assert.ok(!('text' in result));
    });
  }
});

test('distinguishes a retraction notice from a retracted article',async()=>{
  const record={...metadata,commentCorrectionList:{commentCorrection:[{type:'Retraction of'}]}};
  assert.equal((await read({},{records:[record]})).result.status,'ok');
});

test('rejects JATS identity or article-level license conflicts',async t=>{
  const cases=[
    ['wrong XML PMCID',article({id:'PMC9999998'}),'identity_mismatch'],
    ['missing XML PMID',article({pmid:null}),'identity_mismatch'],
    ['missing XML DOI',article({doi:null}),'identity_mismatch'],
    ['wrong XML DOI',article({doi:'10.5555/another-paper'}),'identity_mismatch'],
    ['CC BY metadata with CC BY-NC URI',article({licenseUri:'https://creativecommons.org/licenses/by-nc/4.0/'}),'license_unconfirmed'],
    ['conflicting machine-readable references',article({aliUri:'https://creativecommons.org/licenses/by/3.0/'}),'license_unconfirmed'],
    ['unsupported historical license',article({licenseUri:'https://creativecommons.org/licenses/by/3.0/'}),'license_unconfirmed'],
    ['future license',article({licenseUri:null,aliUri:'https://creativecommons.org/licenses/by/4.0/',aliAttributes:' start_date="2099-01-01"'}),'license_unconfirmed'],
  ];
  for(const [name,xml,kind] of cases){
    await t.test(name,async()=>{
      const {result}=await read({}, {xml});
      assert.equal(result.status,'error');
      assert.equal(result.error.kind,kind);
      assert.ok(!('text' in result));
    });
  }
});

test('rejects DTDs and external entities without returning content',async()=>{
  const xml='<!DOCTYPE article [<!ENTITY external SYSTEM "https://example.invalid/private">]>'+article();
  const {result}=await read({}, {xml});
  assert.equal(result.status,'error');
  assert.equal(result.error.kind,'invalid_upstream_response');
  assert.ok(!('text' in result));
});

test('accepts an inert standard JATS declaration without an internal subset',async()=>{
  const declaration='<!DOCTYPE article PUBLIC "-//NLM//DTD JATS (Z39.96) Journal Archiving and Interchange DTD v1.2 20190208//EN" "JATS-archivearticle1.dtd"';
  const withDeclaration=suffix=>article().replace('?>','?>\n'+declaration+suffix+'>');
  assert.equal((await read({},{xml:withDeclaration('')})).result.status,'ok');
  const blocked=(await read({},{xml:withDeclaration(' []')})).result;
  assert.equal(blocked.error.kind,'invalid_upstream_response');
  assert.ok(!('text' in blocked));
});

test('requires an exact unique section and validates the bounded character limit',async t=>{
  const duplicate=article({body:`<body><sec><title>Introduction</title><p>First.</p></sec><sec><title>Introduction</title><p>Second.</p></sec></body>`});
  const notFound=await read({section:'introduction'});
  assert.equal(notFound.result.error.kind,'section_not_found');
  const ambiguous=await read({}, {xml:duplicate});
  assert.equal(ambiguous.result.error.kind,'ambiguous_section');
  const truncated=await read({max_chars:10});
  assert.equal(truncated.result.status,'ok');
  assert.equal(Array.from(truncated.result.text).length,10);
  assert.equal(truncated.result.truncated,true);
  const invalid=await read({max_chars:3501});
  assert.equal(invalid.result.error.kind,'invalid_input');
  assert.equal(invalid.h.calls.length,0);
});

test('rejects non-XML, redirected, and non-200 full-text responses',async t=>{
  for(const [name,options] of [
    ['HTML response',{xmlType:'text/html'}],
    ['redirect',{xmlStatus:302}],
    ['partial response',{xmlStatus:206}],
  ]){
    await t.test(name,async()=>{
      const {result}=await read({},options);
      assert.equal(result.status,'error');
      assert.equal(result.error.kind,'invalid_upstream_response');
      assert.ok(!('text' in result));
    });
  }
});
