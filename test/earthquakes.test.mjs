import assert from 'node:assert/strict';
import {test} from 'node:test';
import {searchEarthquakes} from '../earthquakes.mjs';
import {ReaderError} from '../network.mjs';

const query={start_date:'2024-02-29',end_date:'2024-03-01',min_magnitude:5,limit:2};
const id='fixture-42';
const event={type:'Feature',id,properties:{type:'earthquake',time:Date.parse('2024-03-01T23:59:59.999Z'),
  mag:5.7,magType:'mw',url:'https://earthquake.usgs.gov/earthquakes/eventpage/'+id,place:'Fixture region'},
geometry:{type:'Point',coordinates:[134.5,-23.6,12]}};
const page=(...features)=>({type:'FeatureCollection',features});

test('requests only the bounded UTC catalog page and returns attributed observations',async()=>{
  const result=await searchEarthquakes(query,async(url,{signal})=>{
    assert.equal(url.origin,'https://earthquake.usgs.gov');
    assert.equal(url.pathname,'/fdsnws/event/1/query');
    assert.deepEqual(Object.fromEntries(url.searchParams),{format:'geojson',eventtype:'earthquake',orderby:'time',
      starttime:'2024-02-29T00:00:00.000Z',endtime:'2024-03-02T00:00:00.000Z',minmagnitude:'5',limit:'3'});
    assert.ok(signal instanceof AbortSignal);
    return page(event);
  });
  assert.equal(result.status,'ok');
  assert.equal(result.limit_reached,false);
  assert.equal(result.returned_count,1);
  assert.ok(Number.isFinite(Date.parse(result.retrieved_at)));
  assert.deepEqual(result.events,[{id,source_url:event.properties.url,occurred_at:'2024-03-01T23:59:59.999Z',
    magnitude:5.7,magnitude_type:'mw',place:'Fixture region',coordinates:{longitude:134.5,latitude:-23.6,depth_km:12}}]);
});

test('distinguishes empty, partial, unusable, and rate-limited pages',async()=>{
  const empty=await searchEarthquakes(query,async()=>page());
  assert.equal(empty.status,'empty');
  for(const rejected of [event,{...event,properties:{...event.properties,url:'https://example.org/wrong'}},
    {...event,properties:{...event.properties,mag:4}}]){
    const partial=await searchEarthquakes(query,async()=>page(event,rejected));
    assert.equal(partial.status,'partial');
    assert.equal(partial.omitted_count,1);
    assert.equal(partial.limit_reached,false);
  }
  await assert.rejects(searchEarthquakes(query,async()=>page({})),{kind:'invalid_upstream_response'});
  await assert.rejects(searchEarthquakes(query,async()=>page(event,event,event,event)),{kind:'invalid_upstream_response'});
  await assert.rejects(searchEarthquakes(query,async()=>{throw new ReaderError('rate_limited','Bounded fixture',429);}),
    {kind:'rate_limited',upstreamStatus:429});
});

test('includes the final fractional second, excludes next midnight and reports a boundary-filled page',async()=>{
  const midnight={...event,properties:{...event.properties,time:Date.parse('2024-03-02T00:00:00.000Z')}};
  const result=await searchEarthquakes({...query,limit:1},async()=>page(midnight,event));
  assert.equal(result.status,'ok');
  assert.equal(result.boundary_excluded,1);
  assert.equal(result.omitted_count,0);
  assert.equal(result.events[0].occurred_at,'2024-03-01T23:59:59.999Z');
  assert.equal(result.limit_reached,true);
  const filled=await searchEarthquakes({...query,limit:1},async()=>page(midnight,midnight));
  assert.equal(filled.status,'partial');
  assert.equal(filled.boundary_excluded,2);
  assert.equal(filled.returned_count,0);
  assert.equal(filled.limit_reached,false);
  const empty=await searchEarthquakes({...query,limit:1},async()=>page(midnight));
  assert.equal(empty.status,'empty');
});

test('keeps missing coordinates and depth explicit without fabricating measurements',async()=>{
  const noPoint=await searchEarthquakes(query,async()=>page({...event,geometry:null}));
  assert.equal(noPoint.events[0].coordinates,null);
  const noDepth=await searchEarthquakes(query,async()=>page({...event,geometry:{type:'Point',coordinates:[0,0]}}));
  assert.deepEqual(noDepth.events[0].coordinates,{longitude:0,latitude:0,depth_km:null});
});
