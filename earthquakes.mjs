import {getJson, pace, ReaderError} from './network.mjs';

const origin='https://earthquake.usgs.gov';
const endpoint=origin+'/fdsnws/event/1/query';
const day=86_400_000;
const schedule=pace(1100);

function utcDay(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;
  const time=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(time)&&new Date(time).toISOString().startsWith(value+'T')?time:NaN;
}

function eventRecord(feature,{start,end,minMagnitude}){
  const {id,properties,geometry}=feature??{};
  if(feature?.type!=='Feature'||typeof id!=='string'||!/^[a-z0-9_-]{1,64}$/i.test(id)||
      properties?.type!=='earthquake'||!Number.isSafeInteger(properties.time)||
      properties.time<start||properties.time>=end||!Number.isFinite(properties.mag)||
      properties.mag<minMagnitude)return null;
  const source_url=origin+'/earthquakes/eventpage/'+id;
  if(properties.url!==source_url&&properties.url!==source_url+'/')return null;
  const [longitude,latitude,depth_km]=Array.isArray(geometry?.coordinates)?geometry.coordinates:[];
  const coordinates=geometry?.type==='Point'&&Number.isFinite(longitude)&&Math.abs(longitude)<=180&&
    Number.isFinite(latitude)&&Math.abs(latitude)<=90?
      {longitude,latitude,depth_km:Number.isFinite(depth_km)?depth_km:null}:null;
  return {id,source_url,occurred_at:new Date(properties.time).toISOString(),magnitude:properties.mag,
    magnitude_type:typeof properties.magType==='string'?properties.magType.slice(0,32).toWellFormed():null,
    place:typeof properties.place==='string'?properties.place.slice(0,250).toWellFormed():null,coordinates};
}

export async function searchEarthquakes({start_date,end_date,min_magnitude=5,limit=5},json=getJson){
  const start=utcDay(start_date),last=utcDay(end_date);
  if(!Number.isFinite(start)||!Number.isFinite(last)||last<start||last-start>=31*day||
      !Number.isFinite(min_magnitude)||min_magnitude<0||min_magnitude>10||
      !Number.isInteger(limit)||limit<1||limit>10){
    throw new ReaderError('invalid_input','Use an inclusive window of at most 31 UTC dates, a minimum magnitude from 0 to 10, and a limit from 1 to 10.');
  }
  // The catalog can discard fractional seconds and treats its end time as inclusive.
  const end=last+day;
  const responseLimit=limit+1;
  const url=new URL(endpoint);
  url.search=new URLSearchParams({format:'geojson',eventtype:'earthquake',orderby:'time',
    starttime:new Date(start).toISOString(),endtime:new Date(end).toISOString(),minmagnitude:String(min_magnitude),limit:String(responseLimit)});
  const signal=AbortSignal.timeout(15_000);
  let data;
  try {
    data=await (json===getJson?schedule(signal,()=>json(url,{signal})):json(url,{signal}));
  } catch(error) {
    if(error?.name==='AbortError'||error?.name==='TimeoutError'){
      throw new ReaderError('timeout','The USGS catalog request exceeded its time limit.');
    }
    throw error;
  }
  if(data?.type!=='FeatureCollection'||!Array.isArray(data.features)||data.features.length>responseLimit){
    throw new ReaderError('invalid_upstream_response','The USGS catalog returned an unexpected result page.');
  }
  const events=[];
  const seen=new Set();
  let boundary_excluded=0;
  for(const feature of data.features){
    if(feature?.type==='Feature'&&feature.properties?.type==='earthquake'&&feature.properties.time===end){
      boundary_excluded++;
      continue;
    }
    const event=eventRecord(feature,{start,end,minMagnitude:min_magnitude});
    if(!event||seen.has(event.id))continue;
    seen.add(event.id);
    events.push(event);
  }
  const omitted=data.features.length-boundary_excluded-events.length;
  if(omitted&&!events.length)throw new ReaderError('invalid_upstream_response','The USGS catalog page supplied no verifiable event records.');
  const boundaryLimited=data.features.length===responseLimit&&boundary_excluded>0&&events.length<limit;
  const returned=events.slice(0,limit);
  return {source:'usgs',source_url:url.href,retrieved_at:new Date().toISOString(),
    status:omitted||boundaryLimited?'partial':returned.length?'ok':'empty',window:{start_date,end_date},min_magnitude,limit,
    candidate_count:data.features.length,returned_count:returned.length,omitted_count:omitted,boundary_excluded,
    limit_reached:returned.length===limit,events:returned};
}
