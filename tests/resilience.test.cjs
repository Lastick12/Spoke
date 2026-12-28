const assert = require('node:assert/strict');
const {test} = require('node:test');
const load = require('./load-ts.cjs');

test('discovery only answers on an enabled link and omits secrets',async t=>{
  const {announceLan,findLan} = load('server/src/discovery.ts');
  const links=[{address:'127.0.0.1',netmask:'255.0.0.0'}];
  const info={name:'Spoke',fingerprint:'b'.repeat(64),port:12345};
  const get=()=>({...info,password:'not-for-discovery',mediaKey:'not-for-discovery'});
  assert.equal(await announceLan([],get,links),undefined);
  const close=await announceLan(['127.0.0.1'],get,links);
  assert.ok(close);
  t.after(close);
  assert.deepEqual(await findLan(links),[{...info,address:'127.0.0.1'}]);
});

test('screen bitrate falls and recovers only with repeated, relevant measurements',async()=>{
  const {ScreenBudget,adaptViewer,configureLayers} = load('client/src/network/streamQuality.ts');
  const preset={resolution:'1080p',scenario:'game',bitrateMbps:6,fps:60};
  const encodings=[{scaleResolutionDownBy:1},{scaleResolutionDownBy:4},{scaleResolutionDownBy:2}];
  configureLayers(encodings,preset,false);
  assert.deepEqual(encodings.map(e=>e.maxBitrate),[6000000,800000,2200000]);
  const changes=[];
  const sender={getParameters:()=>({encodings}),setParameters:async p=>{changes.push(p.encodings[0].maxBitrate);}};
  const budget=new ScreenBudget(preset);
  for(const sample of [10,0,null,7,9,null,0,0,0,0,0,0]) {
    budget.observe(sender,sample);
    await Promise.resolve();
  }
  assert.deepEqual(changes,[3900000,6000000]);
  const levels=[];
  const pub={track:{mediaStreamTrack:{id:'screen'}},setVideoQuality:q=>levels.push(q)};
  for(const loss of [6,6,10,10,0,0,0,0,0]) {
    adaptViewer(pub,new Map([['other',99]]));
    adaptViewer(pub,new Map([['screen',loss]]));
  }
  assert.deepEqual(levels,[1,0,2]);
});

test('pending history cannot restore deleted content or a previous call',async t=>{
  const {roomFeed}=load('client/src/network/roomFeed.ts');
  let done,state;
  t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>{done=messages=>resolve(Response.json({ok:true,messages}));}));
  const feed=roomFeed({ticket:'test',chatVersion:2,baseUrl:'https://localhost'},'user',s=>{state=s;});
  feed.show('main',true);
  feed.receive({type:'chatDeleted',roomId:'main',id:'1'});
  done([{roomId:'main',id:'1'},{roomId:'main',id:'2'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(state.messages.map(m=>m.id),['2']);
  feed.show('other',true);
  feed.show(null,false);
  done([{roomId:'other',id:'3'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(state.messages,[]);
});
