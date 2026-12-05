import { getJson, pace, ReaderError } from './network.mjs';

const base='https://api.ror.org/v2/organizations';
const rorId=/^(?:https:\/\/ror\.org\/)?(0[0-9a-hj-km-np-tv-z]{6}[0-9]{2})\/?$/i;
const bad=()=>new ReaderError('invalid_upstream_response','ROR returned unexpected data.');
const clip=(v,max)=>typeof v==='string'&&v.trim()?v.trim().slice(0,max).toWellFormed():null;
const statuses=['active','inactive','withdrawn'];
const paced=pace(6500);
const request=(url,{signal})=>paced(signal,()=>getJson(url,{signal}));

function rorRecord(item) {
  const id=typeof item?.id==='string'?rorId.exec(item.id)?.[1]:null;
  if(!id||item.id!=='https://ror.org/'+id||!Array.isArray(item.names)||!statuses.includes(item.status))throw bad();
  const display=item.names.filter(n=>Array.isArray(n?.types)&&n.types.includes('ror_display'));
  if(display.length!==1||!clip(display[0].value,300))throw bad();
  const locations=Array.isArray(item.locations)?item.locations:[];
  const types=Array.isArray(item.types)?item.types:[];
  return {ror_id:id,source_url:item.id,name:clip(display[0].value,300),status:item.status,
    types:types.slice(0,10).map(v=>clip(v,50)).filter(Boolean),
    locations:locations.slice(0,5).map(location=>{
      const g=location?.geonames_details;
      return {city:clip(g?.name,160),country_code:clip(g?.country_code,2)};
    }),
    locations_truncated:locations.length>5};
}

export async function searchResearchOrganizations({query,limit=5},fetch=request){
  const signal=AbortSignal.timeout(15_000);
  const id=rorId.exec(query)?.[1]?.toLowerCase();
  if(id){
    const record=rorRecord(await fetch(new URL(base+'/'+id),{signal}));
    if(record.ror_id!==id)throw new ReaderError('identity_mismatch','ROR returned a different organization ID.');
    return {source:'ror',status:'ok',coverage:'exact_ror_id',retrieved_at:new Date().toISOString(),records:[record]};
  }
  const words=query.match(/[\p{L}\p{N}\p{M}]+/gu);
  if(!words?.length||/^https?:/i.test(query))throw new ReaderError('invalid_input','Use an organization name or a ROR ID.');
  const url=new URL(base);
  url.searchParams.set('query','"'+words.join(' ')+'"');
  const data=await fetch(url,{signal});
  const total=data?.number_of_results;
  const items=data?.items;
  if(!Array.isArray(items)||items.length>20||!Number.isSafeInteger(total)||total<items.length)throw bad();
  const records=items.slice(0,limit).map(rorRecord);
  if(new Set(records.map(r=>r.ror_id)).size!==records.length)throw bad();
  return {source:'ror',status:items.length<Math.min(total,limit)?'partial':total===0?'empty':'ok',
    coverage:'bounded_name_search',query,limit,total,identity_verified:false,records,
    retrieved_at:new Date().toISOString()};
}
