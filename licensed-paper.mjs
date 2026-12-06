import { SaxesParser } from 'saxes';
import { DomUtils, parseDocument } from 'htmlparser2';
import { getBytes, getJson, pace as createPace, ReaderError } from './network.mjs';

const searchUrl = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const fullTextBase = 'https://www.ebi.ac.uk/europepmc/webservices/rest/';
const aliNamespace = 'http://www.niso.org/schemas/ali/1.0/';
const xlinkNamespace = 'http://www.w3.org/1999/xlink';
const pmcidPattern = /^PMC[1-9]\d{0,15}$/i;
const ccBy40 = 'https://creativecommons.org/licenses/by/4.0/';
const externalDeclaration = /^article\s+PUBLIC\s+(["'])([^"']+)\1\s+(["'])([^"']+)\3$/;
const jatsPublicId = /^-\/\/NLM\/\/DTD JATS \(Z39\.96\) Journal (?:Archiving and Interchange|Publishing) DTD(?: with MathML3)? v1\.\d+(?:d\d+)? \d{8}\/\/EN$/;
const jatsSystemId = /^(?:https?:\/\/jats\.nlm\.nih\.gov\/(?:archiving|publishing)\/1\.\d+(?:d\d+)?\/)?JATS-(?:archivearticle|journalpublishing)1(?:-\d+)?(?:-mathml3)?\.dtd$/;
const maxChars = 3500;
const maxXmlBytes = 1_048_576;
const requestTimeoutMs = 40_000;
const defaultPace = createPace(1100);
const invalidResponse = () => new ReaderError('invalid_upstream_response','The source returned an unexpected response.');
const identityMismatch = () => new ReaderError('identity_mismatch','The source returned a different or conflicting identifier.');
const rightsUnconfirmed = () => new ReaderError('license_unconfirmed','The article does not have a matching machine-readable CC BY 4.0 license.');
const unavailable = () => new ReaderError('section_unavailable','The requested section has no eligible paragraphs.');
const now = () => new Date().toISOString();

const isJats = (node,name) => node?.uri==='' && node.local===name;
const children = (node,name) => node.content.filter(value=>typeof value!=='string'&&isJats(value,name));
const elements = node => node.content.filter(value=>typeof value!=='string');
const normalizeText = value => value.normalize('NFC').replace(/\s+/gu,' ').trim();

function attribute(node,local,uri='') {
  const matches=Object.values(node.attributes??{}).filter(value=>value.local===local&&(value.uri??'')===uri);
  return matches.length===1?matches[0].value:null;
}

function textContent(node,excluded=new Set()) {
  const parts=[];
  const visit=content=>{
    for(const value of content){
      if(typeof value==='string')parts.push(value);
      else if(!excluded.has(value.local))visit(value.content);
    }
  };
  visit(node.content);
  return normalizeText(parts.join(''));
}

function parseXml(xml) {
  const roots=[],stack=[];
  const parser=new SaxesParser({xmlns:true});
  let nodeCount=0;
  parser.on('doctype',declaration=>{
    // Saxes does not resolve this declaration or register entities. Require the known
    // external declaration shape, with no trailing internal subset.
    const match=externalDeclaration.exec(declaration.trim());
    if(!match||!jatsPublicId.test(match[2])||!jatsSystemId.test(match[4]))throw invalidResponse();
  });
  parser.on('error',()=>{throw invalidResponse();});
  parser.on('opentag',tag=>{
    if(++nodeCount>50_000||stack.length>=96)throw invalidResponse();
    const node={local:tag.local,uri:tag.uri??'',attributes:tag.attributes,content:[]};
    if(stack.length)stack.at(-1).content.push(node);
    else roots.push(node);
    stack.push(node);
  });
  const append=value=>{
    if(stack.length)stack.at(-1).content.push(value);
    else if(value.trim())throw invalidResponse();
  };
  parser.on('text',append);
  parser.on('cdata',append);
  parser.on('closetag',()=>{
    if(!stack.length)throw invalidResponse();
    stack.pop();
  });
  try{parser.write(xml).close();}
  catch(error){if(error instanceof ReaderError)throw error;throw invalidResponse();}
  if(stack.length||roots.length!==1||!isJats(roots[0],'article'))throw invalidResponse();
  return roots[0];
}

function licensedForArticle(articleMeta) {
  const permissionGroups=children(articleMeta,'permissions');
  if(permissionGroups.length!==1)throw rightsUnconfirmed();
  const licenses=children(permissionGroups[0],'license');
  if(licenses.length!==1)throw rightsUnconfirmed();
  const [license]=licenses;
  const references=[];
  const href=attribute(license,'href',xlinkNamespace);
  if(href!==null)references.push(href);
  const visit=node=>{
    for(const child of elements(node)){
      if(child.local==='license_ref'&&child.uri===aliNamespace){
        const date=attribute(child,'start_date');
        if(date!==null&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
          new Date(date).toISOString().slice(0,10)!==date||date>now().slice(0,10)))throw rightsUnconfirmed();
        references.push(textContent(child));
      }
      else if(isJats(child,'ext-link')){
        const href=attribute(child,'href',xlinkNamespace);
        if(/^https?:\/\/creativecommons\.org\//i.test(href??''))references.push(href);
      }
      else visit(child);
    }
  };
  visit(license);
  const isCcBy40=value=>/^https?:\/\/creativecommons\.org\/licenses\/by\/4\.0\/?$/i.test(value.trim());
  if(!references.length||!references.every(isCcBy40))throw rightsUnconfirmed();
  const copyrightNotices=children(permissionGroups[0],'copyright-statement').map(node=>textContent(node)).filter(Boolean);
  const licenseNotices=children(license,'license-p').map(node=>textContent(node)).filter(Boolean);
  if([...copyrightNotices,...licenseNotices].join(' ').length>8000)throw rightsUnconfirmed();
  return {copyrightNotices,licenseNotices};
}

function articleMetadata(article,pmcid,record) {
  const fronts=children(article,'front');
  if(fronts.length!==1)throw identityMismatch();
  const metas=children(fronts[0],'article-meta');
  if(metas.length!==1)throw identityMismatch();
  const [meta]=metas;
  const ids=children(meta,'article-id');
  const ofType=type=>ids.filter(node=>attribute(node,'pub-id-type')?.toLowerCase()===type);
  const pmcids=ofType('pmcid');
  if(pmcids.length!==1||textContent(pmcids[0]).toUpperCase()!==pmcid)throw identityMismatch();
  for(const [type,expected] of [['pmid',record.pmid],['doi',record.doi]]){
    const matches=ofType(type);
    if(matches.length>1 || (typeof expected==='string' &&
       (matches.length!==1 || textContent(matches[0]).toLowerCase()!==expected.trim().toLowerCase())))throw identityMismatch();
  }
  return meta;
}

const excludedBlocks=new Set([
  'fig','fig-group','table-wrap','table-wrap-group','table','disp-formula','disp-formula-group',
  'supplementary-material','supplementary-material-group','ref-list','ack','app','app-group','fn','fn-group',
  'disp-quote','verse-group','boxed-text','attrib','copyright-statement',
]);
const excludedInline=new Set([
  'fig','fig-group','table-wrap','table-wrap-group','table','disp-formula','disp-formula-group',
  'inline-formula','math','tex-math','graphic','inline-graphic','media','supplementary-material',
  'supplementary-material-group','fn','fn-group',
  'disp-quote','verse-group','boxed-text','attrib','copyright-statement',
]);

const separateRights = ['permissions','license','copyright-statement','attrib'];
const carriesDirectRights = node=>separateRights.some(name=>children(node,name).length>0);
function carriesSeparateRights(node) {
  return carriesDirectRights(node)||children(node,'sec-meta').some(carriesDirectRights);
}

function paragraphText(node) {
  const marked=descendant=>carriesSeparateRights(descendant)||elements(descendant)
    .some(child=>!excludedInline.has(child.local)&&marked(child));
  if(marked(node))return '';
  return textContent(node,excludedInline);
}

function openingParagraphs(body) {
  const paragraphs=[];
  for(const child of elements(body)){
    if(isJats(child,'sec'))break;
    if(isJats(child,'p')){
      const text=paragraphText(child);
      if(text)paragraphs.push(text);
    }
  }
  return paragraphs;
}

function namedSectionParagraphs(body,wanted) {
  const sections=[];
  const walk=node=>{
    for(const child of elements(node)){
      if(isJats(child,'sec'))sections.push(child);
      if(!excludedBlocks.has(child.local)&&!carriesSeparateRights(child))walk(child);
    }
  };
  walk(body);
  const matches=sections.filter(section=>{
    const titles=children(section,'title');
    return titles.length===1&&normalizeText(textContent(titles[0]))===wanted;
  });
  if(matches.length>1)throw new ReaderError('ambiguous_section','More than one section has that exact title.');
  if(!matches.length)throw new ReaderError('section_not_found','No section has that exact title.');
  if(carriesSeparateRights(matches[0]))return [];
  const paragraphs=[];
  const collect=node=>{
    for(const child of elements(node)){
      if(isJats(child,'sec')||excludedBlocks.has(child.local)||carriesSeparateRights(child))continue;
      if(isJats(child,'p')){
        const text=paragraphText(child);
        if(text)paragraphs.push(text);
      }else collect(child);
    }
  };
  collect(matches[0]);
  return paragraphs;
}

function retracted(record) {
  if(record.isRetracted===true||String(record.isRetracted??'').toUpperCase()==='Y')return true;
  const publicationTypes=Array.isArray(record.pubTypeList?.pubType)?record.pubTypeList.pubType:[];
  if(publicationTypes.some(value=>String(value).toLowerCase().replace(/[\s_-]+/g,'')==='retractedpublication'))return true;
  const notices=Array.isArray(record.commentCorrectionList?.commentCorrection)?record.commentCorrectionList.commentCorrection:[];
  return notices.some(value=>String(value?.type??'').toLowerCase().replace(/[\s_-]+/g,'')==='retractionin');
}

function resultError(error,retrievedAt) {
  const kind=error instanceof ReaderError?error.kind:
    error?.name==='AbortError'||error?.name==='TimeoutError'?'timeout':'invalid_upstream_response';
  const message=error instanceof ReaderError?error.message:
    kind==='timeout'?'The provider exceeded the time limit.':'The provider response could not be processed.';
  return {status:'error',retrieved_at:retrievedAt,error:{kind,message,
    ...(error instanceof ReaderError&&error.upstreamStatus?{upstream_status:error.upstreamStatus}:{})}};
}

/** Read a single identity- and license-verified section from Europe PMC JATS XML. */
export async function readLicensedPaper(input,{json=getJson,bytes=getBytes,pace:requestPace=defaultPace}={},deadline) {
  const retrievedAt=now();
  const signal=deadline??AbortSignal.timeout(requestTimeoutMs);
  try{
    if(!input||typeof input!=='object'||Array.isArray(input))throw new ReaderError('invalid_input','Supply a PMCID, an exact section title, and an optional character limit.');
    const rawId=input.id;
    const section=input.section;
    const limit=input.max_chars===undefined?maxChars:input.max_chars;
    if(typeof rawId!=='string'||!pmcidPattern.test(rawId)||typeof section!=='string'||!section.trim()||
       section!==section.trim()||Array.from(section).length>300||/[\u0000-\u001f\u007f]/.test(section)||
       !Number.isInteger(limit)||limit<1||limit>maxChars){
      throw new ReaderError('invalid_input','Use a PMCID, an exact section title, and max_chars from 1 to 3500.');
    }
    if(typeof json!=='function'||typeof bytes!=='function'||typeof requestPace!=='function')throw invalidResponse();
    const pmcid=rawId.toUpperCase();
    const wanted=normalizeText(section);
    const queryUrl=new URL(searchUrl);
    queryUrl.search=new URLSearchParams({query:`PMCID:${pmcid} AND SRC:MED`,format:'json',resultType:'core',pageSize:'2'}).toString();
    const response=await requestPace(signal,()=>json(queryUrl,{signal}));
    const records=response?.resultList?.result;
    const hits=response?.hitCount;
    if(!Array.isArray(records)||!Number.isSafeInteger(hits)||hits<0)throw invalidResponse();
    if(hits===0&&records.length===0)throw new ReaderError('not_found','Europe PMC did not find this PMCID.');
    if(hits!==1||records.length!==1)throw identityMismatch();
    const record=records[0];
    if(record?.source!=='MED'||record.pmcid!==pmcid||typeof record.id!=='string'||!/^\d+$/.test(record.id)||
       (record.pmid!==undefined&&record.pmid!==record.id))throw identityMismatch();
    if(record.pubTypeList?.pubType&&(!Array.isArray(record.pubTypeList.pubType)||
       record.pubTypeList.pubType.some(value=>typeof value!=='string')))throw invalidResponse();
    if(retracted(record))throw new ReaderError('retracted','The Europe PMC record has a retraction notice.');
    if(record.isOpenAccess!=='Y')throw rightsUnconfirmed();
    if(typeof record.license!=='string'||record.license.trim().toLowerCase().replace(/[\s_-]+/g,'')!=='ccby')
      throw rightsUnconfirmed();
    const title=typeof record.title==='string'?normalizeText(DomUtils.textContent(parseDocument(record.title))):'';
    const authorRows=Array.isArray(record.authorList?.author)?record.authorList.author:[];
    const authors=authorRows.map(row=>row?.collectiveName??row?.fullName)
      .filter(value=>typeof value==='string'&&value.trim()).map(normalizeText);
    if(!title||title.length>1000||!authors.length||authors.length>50||
       authors.length!==authorRows.length||authors.some(name=>name.length>200))throw rightsUnconfirmed();

    const fullTextUrl=new URL(`${pmcid}/fullTextXML`,fullTextBase);
    const xmlResponse=await requestPace(signal,()=>bytes(fullTextUrl,{signal,
      accept:'application/xml, text/xml'}));
    if(xmlResponse?.status!==200||xmlResponse.location||!Buffer.isBuffer(xmlResponse.body)||
       !xmlResponse.body.length||xmlResponse.body.length>maxXmlBytes||
       !/^(?:application\/(?:xml|[\w.+-]+\+xml)|text\/xml)\b/i.test(xmlResponse.type??''))throw invalidResponse();
    let xml;
    try{xml=new TextDecoder('utf-8',{fatal:true}).decode(xmlResponse.body);}
    catch{throw invalidResponse();}
    const article=parseXml(xml);
    const articleMeta=articleMetadata(article,pmcid,{pmid:record.id,doi:record.doi});
    const license=licensedForArticle(articleMeta);
    const bodies=children(article,'body');
    if(bodies.length!==1||carriesSeparateRights(bodies[0]))throw unavailable();
    const paragraphs=wanted==='opening'?openingParagraphs(bodies[0]):namedSectionParagraphs(bodies[0],wanted);
    if(!paragraphs.length)throw unavailable();
    const fullText=paragraphs.join('\n\n');
    const characters=Array.from(fullText);
    const text=characters.slice(0,limit).join('');
    return {status:'ok',source:'europe_pmc',source_url:`https://europepmc.org/article/PMC/${pmcid}`,
      retrieved_at:retrievedAt,ids:{pmcid,pmid:record.id,doi:typeof record.doi==='string'?record.doi:null},
      article_version:null,
      title,authors,copyright_notices:license.copyrightNotices,license_notices:license.licenseNotices,
      license:'CC BY',license_uri:ccBy40,section:wanted,text,truncated:characters.length>limit,
      notes:['Only paragraphs from the exact named section are returned; "opening" means body-level paragraphs before the first section.',
        'This excerpt was selected and normalized; follow the source and license links for the original and all applicable notices.',
        'Figures, tables, formulas, and supplementary material are omitted. Embedded third-party material may have separate rights.']};
  }catch(error){return resultError(error,retrievedAt);}
}
