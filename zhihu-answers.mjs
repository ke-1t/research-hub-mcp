import {getZhihuQuestionPage, ReaderError} from './network.mjs';

const publicZhihu='https://www.zhihu.com';
const questionPath=/^\/question\/([1-9][0-9]{0,19})\/?$/;
const answerPath=/^\/question\/([1-9][0-9]{0,19})\/answer\/([1-9][0-9]{0,19})\/?$/;
const answerId=/^[1-9][0-9]{0,19}$/;
const badPage=()=>new ReaderError('invalid_upstream_response','Zhihu returned an unexpected question answer page.');

function publicPath(value,pattern){
  if(typeof value!=='string'||value.length>2048)return null;
  let url;
  try{url=new URL(value);}catch{return null;}
  if(url.origin!==publicZhihu||url.username||url.password)return null;
  return pattern.exec(url.pathname);
}

export async function listZhihuQuestionAnswers({question,limit=5,offset=0},{
  enabled=process.env.RESEARCH_HUB_ZHIHU_QUESTION_READS_ENABLED==='1',
  accessSecret=process.env.RESEARCH_HUB_OSS_ZHIHU_ACCESS_SECRET,
  fetchPage=getZhihuQuestionPage,
}={}){
  const question_id=publicPath(question,questionPath)?.[1];
  if(!question_id||!Number.isInteger(limit)||limit<1||limit>20||!Number.isSafeInteger(offset)||offset<0){
    throw new ReaderError('invalid_input','Supply a public Zhihu question URL, a page limit of 1–20 and a valid offset.');
  }
  if(!enabled||!accessSecret){
    throw new ReaderError('not_configured','Zhihu question reads require explicit server opt-in and an authorized access secret.');
  }
  const source_url=publicZhihu+'/question/'+question_id;
  const endpoint=new URL('https://developer.zhihu.com/api/v1/content/question_answers');
  endpoint.search=new URLSearchParams({QuestionUrl:source_url,Offset:String(offset),Limit:String(limit)});
  const response=await fetchPage(endpoint,accessSecret);
  if(!Number.isInteger(response?.Code))throw badPage();
  if(response.Code!==0){
    const kind=[30001,30002].includes(response.Code)?'rate_limited':
      [20001,30003].includes(response.Code)?'upstream_denied':'upstream_error';
    throw new ReaderError(kind,'Zhihu did not supply the requested answer page.');
  }
  const data=response.Data;
  if(!Array.isArray(data?.Items)||data.Items.length>limit||typeof data.Paging?.IsEnd!=='boolean')throw badPage();
  const {IsEnd,NextOffset,Totals}=data.Paging;
  const next_offset=!IsEnd&&Number.isSafeInteger(NextOffset)&&NextOffset>offset?NextOffset:null;
  const paging=IsEnd?'end_reported':next_offset!==null?'continuation_reported':'continuation_unavailable';
  const items=[],seen=new Set(),skipped={invalid:0,duplicate:0};
  for(const row of data.Items){
    const match=publicPath(row?.Url,answerPath);
    if(row?.ContentType!=='answer'||typeof row.ContentToken!=='string'||!row.ContentToken||
       !match||match[1]!==question_id||(answerId.test(row.ContentToken)&&row.ContentToken!==match[2])){
      skipped.invalid++;
      continue;
    }
    const answer_id=match[2];
    if(seen.has(answer_id)){skipped.duplicate++;continue;}
    seen.add(answer_id);
    items.push({answer_id,source_url:source_url+'/answer/'+answer_id});
  }
  const status=skipped.invalid||skipped.duplicate||paging==='continuation_unavailable'?'partial':
    items.length?'ok':'empty';
  return {provider:'Zhihu Data Platform',question_id,source_url,status,retrieved_at:new Date().toISOString(),
    coverage:'one_provider_filtered_answer_page',offset,limit,items,skipped,paging,next_offset,
    provider_reported_total:Number.isSafeInteger(Totals)&&Totals>=0?Totals:null};
}
