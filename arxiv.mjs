import { SaxesParser } from 'saxes';
import { ReaderError } from './network.mjs';

const atom='http://www.w3.org/2005/Atom';
const arxiv='http://arxiv.org/schemas/atom';
const opensearch='http://a9.com/-/spec/opensearch/1.1/';
const invalid=()=>new ReaderError('invalid_upstream_response','arXiv returned an invalid Atom response.');

export function arxivId(value) {
  if(typeof value!=='string')return null;
  const match=/^(\d{4}\.\d{4,5}|[a-z][a-z0-9.-]*\/\d{7})(v([1-9]\d{0,5}))?$/i.exec(value.trim().replace(/^arxiv:/i,''));
  if(!match)return null;
  const base=match[1].toLowerCase();
  const version=match[3]?Number(match[3]):null;
  return {base,version,id:base+(version?'v'+version:'')};
}

const entries=(node,uri,name)=>node.children.filter(x=>x.uri===uri&&x.name===name);
const text=(node,uri,name)=>entries(node,uri,name)[0]?.text.replace(/\s+/g,' ').trim()||null;
function counter(node,name) {
  const value=text(node,opensearch,name);
  if(!value||!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value)))throw invalid();
  return Number(value);
}
const date=value=>value&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value))?value:null;

export function parseArxivFeed(response) {
  if(response?.status!==200||response.location||!Buffer.isBuffer(response.body)||response.body.length>1_048_576||
     !/^(?:application\/(?:atom\+xml|xml)|text\/xml)\b/i.test(response.type??''))throw invalid();
  const document={children:[],text:''};
  const stack=[document];
  let count=0;
  const parser=new SaxesParser({xmlns:true});
  parser.on('doctype',()=>{throw invalid();});
  parser.on('error',()=>{throw invalid();});
  parser.on('opentag',tag=>{
    if(++count>30_000||stack.length>=32)throw invalid();
    const node={name:tag.local,uri:tag.uri,text:'',children:[]};
    stack.at(-1).children.push(node);
    stack.push(node);
  });
  const append=value=>{stack.at(-1).text+=value;};
  parser.on('text',append);
  parser.on('cdata',append);
  parser.on('closetag',()=>{const node=stack.pop();stack.at(-1).text+=node.text;});
  try{parser.write(new TextDecoder('utf-8',{fatal:true}).decode(response.body)).close();}
  catch(error){if(error instanceof ReaderError)throw error;throw invalid();}
  const [feed]=document.children;
  if(document.children.length!==1||feed.name!=='feed'||feed.uri!==atom)throw invalid();
  const total=counter(feed,'totalResults'),start=counter(feed,'startIndex'),pageSize=counter(feed,'itemsPerPage');
  const records=entries(feed,atom,'entry').map(entry=>{
    const url=text(entry,atom,'id')??'';
    if(/^https?:\/\/(?:www\.)?arxiv\.org\/api\/errors(?:[#/]|$)/.test(url)){
      throw new ReaderError('upstream_error','arXiv reported a query error inside the Atom response.');
    }
    const identity=arxivId(/^https?:\/\/(?:www\.)?arxiv\.org\/abs\/([^?#]+)$/.exec(url)?.[1]);
    if(!identity?.version)throw invalid();
    return {...identity,title:text(entry,atom,'title')?.slice(0,1000)??null,
      authors:entries(entry,atom,'author').map(a=>text(a,atom,'name')?.slice(0,150)).filter(Boolean),
      journal:text(entry,arxiv,'journal_ref')?.slice(0,300)??null,doi:text(entry,arxiv,'doi'),
      published:date(text(entry,atom,'published')),updated:date(text(entry,atom,'updated'))};
  });
  if(records.length>pageSize||records.length>Math.max(0,total-start)||new Set(records.map(r=>r.id)).size!==records.length)throw invalid();
  return {total,start,records};
}
