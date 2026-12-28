const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { X509Certificate } = require('node:crypto');
const WebSocket = require('../server/node_modules/ws');
const { fixture } = require('./server-fixture.cjs');

const {signed}=require('./server-fixture.cjs');
const AVATAR='UklGRkIEAABXRUJQVlA4WAoAAAAgAAAAfwAAfwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggVAIAADARAJ0BKoAAgAA+bTaXSCQjIiEoFAgogA2JY27hc/D51tqq3Uvyl/FXpO+NO4HImWA8Q/pAeYDHM/QA6UT9k/1uYwK1eWBhgPRaz1fsg9hbKqxXCv3275Kbhb3f/0nvTyAyEuHxzf1gNokd+ni9emSyAPBN8I0uLzTPwml0uuutUs5S7DxRypaXuTY3Pvt4AR+AAP79K0//sHV1WWwH/DQCRjDw6b1QFy9vmbvmwTB3q8gZGx+w5oQpcs/QyE1CfKZ4mGtY73pd3mP36bA5UmwaCY75XCC+3O4ANKIhDf/yDbo/kY2EsOYHda+DrUNxtkLfc22LX1JBmCx8GZUQJvgZtMHHD19t2R7/YAMAqFG5amskbJ4x5tYc0CoRcYOPOiiTLtjDEyV3p+JDQf/Vyg1+xvXQ3ZX4CS3od1TqZvqbBE3yDwqOiiIrLMW4DUkeCxeN9rTYBdC1QrckFyak9DfcrC8iKEZMjA93dttO6Z5hMLMEzP9rH7FwY4LOnBxQada+YYVWH7queY9fT/eQIemmksh9hUvYUbQ3yZRN2lZ8pDbzTRITxpqt2dRV/10BaoyVDn/Pfsbgb1wJdmX/Kt2VBOXxdUfyBw2pNwR8VGw66YcGVSlphpkFlfPrjrGPmstb2XT+5MCPIzgJQUK6rfBh2UoxBjkmdiAW47Z46oEsBcly7iMhRyLsmtrh025mZY4Z83K+0y+ZFlsaj7eNaVq3EQJrJjmh0fvBSD/EKHv6dIVcoUzaW3LVgO8BHiEydIz2BsUQl6qxad8DBb3rDZAAAAAA';
const PROFILE_AVATAR='UklGRgADAABXRUJQVlA4WAoAAAAgAAAA/wAA/wAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggEgEAAFAVAJ0BKgABAAE+bTaXSKQjIiEkP3gAgA2JZ27hdgEMwAaAD5AABugKGyRcsgobJFyyChskXLIKGyRcsgobJFyyChskXLHA3V2zXHccPmdPNFyxxEt2WVtm2AsgR27lgV00f1mXI8tUNilkbYFdNNUBY4iWFDYpZfCYqvTjIKEaOVrMuR3FbAh1A6D1TUAPGaZeHccPmdbrdbobFbAsgobJFyyChskXLIKGyRcsgobJFyAAAP7+as//q0PWk60n3PvYFPiXmEAqQhl+1iAAAbf/l7L/+sr9ljssfjAdbDmJagUtq4joQibwWjKGvagPb8TZGziTDwAJ1hYiJjwFlLIxFlQwy9lLIxFlQwgAAAAAAAA=';
const GIF='R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const ROLE='UklGRhwDAABXRUJQVlA4WAoAAAAgAAAAPwAAPwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggLgEAANAIAJ0BKkAAQAA+bS6URiQioiEwGAkAgA2JZADTmXi7z+d/jN+KscA2wGh/5JqV4HtNe6H9UIYyb/YlI2xlW0ycjd71vPiKFpOyAtNyPcAA/ubO3/aWCprb9NDwkdn24EtUcWjfLQhTL6yVeJA9NKZVHtA2z4r+rMLQVdmPwOzhO9s6rrN/4MmavnqVEM/l4Ej68r0ZqWfMSCS2WOFsc4EhODysJztCUoMw8BujlgGh8h1QZfYLPZ/lXchhL6rD9aUxlEakgrvN6XBwb3t0YOrfx0/00740kiNE/k0aGRbT7fefKr/KXbAH4/DIt2xFuu6X5C/spFCqwhlwu/oCfjMLSZcLKLTVkvQE9DtMF2O11YPjtol8Z1R1BX33mcQ/yWQeU7GMtuHffAAAAAAA';

test('secure server, lobby, isolated audio probe, restart', { timeout: 45000 }, async t => {
  const vc = fixture(28110);
  t.after(() => vc.dispose());
  await vc.start();
  const pin = vc.pin;
  assert.equal(new X509Certificate(vc.ca).fingerprint256.replaceAll(':', '').toLowerCase(), pin);
  const health = await vc.request('/api/health');
  assert.equal(health.data.mediaReady, true);
  assert.equal(health.data.protocolVersion, 3);
  assert.equal((await vc.request('/api/auth', { password: 'wrong', encryptedMedia: true })).status, 401);
  const auth = { password: vc.config.password, encryptedMedia: true };
  const owner = new URL(vc.ownerInvite).searchParams.get('p');
  for (const [password, role] of [[owner, 'owner'], [auth.password, 'guest']]) {
    const { data } = await vc.request('/api/auth', { password, encryptedMedia: true });
    assert.equal(data.role, role);
    assert.ok(data.guestPassword === auth.password && !data.mediaKey && !data.owner && !data.admin);
  }
  assert.equal((await vc.request('/api/auth', { password: auth.password })).status, 403);
  assert.equal((await vc.request('/api/manage', { ...auth, action:'create',name: 'no' })).status, 403);
  const fs = require('node:fs');
  const config = fs.readFileSync(vc.temp + '/server-config.json', 'utf8');
  assert.ok(JSON.parse(config).protectedSecrets && !config.includes(auth.password) && !config.includes(owner));
  assert.ok(!fs.existsSync(vc.temp + '/livekit.runtime.yaml'));
  assert.ok(!fs.readFileSync(vc.temp + '/vc-tls/identity.private.json','utf8').includes('PRIVATE KEY'));
  assert.equal((await vc.request('/api/auth', auth)).data.rooms.length, 4);
  const host=await signed(vc,owner);
  const user=await signed(vc,auth.password);
  const {identity,ticket,ws}=user;
  const manage=(action,opts={},by=host.ticket)=>vc.request('/api/manage',{ticket:by,identity,action,...opts});
  const join=(roomId='main')=>vc.request('/api/token',{...auth,identity,ticket,roomId});
  assert.equal(user.state.onlineCount,2);
  assert.equal((await manage('rename',{name:'X'},ticket)).status,403);
  assert.equal((await manage('access',{room:'main',allowed:['mod'],limit:2})).status,200);
  assert.equal((await join()).status,403);
  assert.equal((await manage('assign',{badge:'mod',enabled:true})).status,200);
  assert.equal((await join()).status,200);
  assert.equal((await manage('kick',{identity:host.identity},ticket)).status,403);
  assert.equal((await manage('mic',{enabled:true})).status,200);
  const grant=JSON.parse(Buffer.from((await join()).data.token.split('.')[1],'base64url')).video;
  assert.deepEqual(grant.canPublishSources,['screen_share','screen_share_audio']);
  assert.equal((await manage('move',{room:'gaming'})).status,200);
  const closed=once(ws,'close');
  assert.equal((await manage('ban')).status,200);
  assert.equal((await closed)[0],4004);
  assert.equal((await manage('unban')).status,200);
  assert.equal((await manage('ownerStyle',{name:'Капитан',color:'#abcdef',separate:false})).status,200);
  assert.equal((await manage('category',{room:'main',name:'Общие'})).status,200);
  const recipient=await signed(vc,auth.password,user.key);
  assert.equal((await manage('transfer')).status,403);
  const prepare=await manage('prepareTransfer');
  assert.equal((await manage('transfer',{code:prepare.data.code})).status,200);
  assert.equal((await vc.request('/api/auth',{...auth,password:owner})).status,401);
  assert.equal((await manage('rename',{name:'Клуб'},recipient.ticket)).status,200);
  recipient.ws.close();
  host.ws.close();
  await vc.stop();await vc.start(false);
  assert.equal(vc.pin,pin);
  const again=await signed(vc,auth.password,user.key);
  assert.ok(again.state.users[0].badges.includes('mod'));
  assert.equal(again.state.users[0].role,'owner');
  assert.equal(again.state.ownerStyle.name,'Капитан');
  assert.equal(again.state.rooms[0].category,'Общие');
  again.ws.close();
});

for (const shared of [true, false]) {
  test('HTTPS and TURN over TLS on ' + (shared ? 'one port' : 'different ports'), { timeout: 35000 }, async t => {
    const { generate } = require('../server/node_modules/selfsigned');
    const net = require('node:tls');
    const fs = require('node:fs');
    const path = require('node:path');
    const domain = 'turn.vc.test';
    const port = shared ? 28130 : 28145;
    const vc = fixture(shared ? port : 28140, {
      turn: { domain, port, certFile: 'test.crt', keyFile: 'test.key', internalPort: 28139 },
    });
    t.after(() => vc.dispose());
    const { cert, private: key } = await generate([{ name: 'commonName', value: domain }], {
      algorithm: 'sha256', keyType: 'ec',
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: domain }] }],
    });
    fs.writeFileSync(path.join(vc.temp, 'test.crt'), cert);
    fs.writeFileSync(path.join(vc.temp, 'test.key'), key);
    await vc.start();
    const health = await vc.request('/api/health');
    assert.equal(health.data.turn, 'turns:' + domain + ':' + port + '?transport=tcp');
    const {ws,state}=await signed(vc,vc.config.password);
    assert.equal(state.onlineCount,1);
    ws.close();
    const client = net.connect({ host: '127.0.0.1', port, ca: cert, servername: domain });
    client.setTimeout(4000, () => client.destroy(new Error('TURN listener timeout')));
    await once(client, 'secureConnect');
    assert.equal(client.authorized, true);
    // Standard STUN Binding request on the local TURN listener, no external service.
    const request = Buffer.concat([Buffer.from('000100002112a442', 'hex'), require('node:crypto').randomBytes(12)]);
    const response = once(client, 'data');
    client.write(request);
    const [data] = await response;
    client.destroy();
    assert.equal(data.readUInt16BE(), 0x0101);
    assert.deepEqual(data.subarray(8, 20), request.subarray(8, 20));
  });
}


test('profiles, validated assets, server icon and invisible presence', {timeout:45000}, async t => {
  const vc=fixture(28260);
  t.after(()=>vc.dispose());
  await vc.start();
  const ownerPassword=new URL(vc.ownerInvite).searchParams.get('p');
  const host=await signed(vc,ownerPassword);
  const guest=await signed(vc,vc.config.password);
  const nextState=ws=>new Promise(resolve=>{
    const listen=raw=>{const message=JSON.parse(raw);if(message.type==='state'){ws.off('message',listen);resolve(message)}};
    ws.on('message',listen);
  });
  const profile=(body,ticket=guest.ticket)=>vc.request('/api/profile',{ticket,...body});
  assert.equal((await profile({identity:host.identity,about:'not mine'})).status,403);
  assert.equal((await profile({about:'x'},'bad-ticket')).status,403);
  assert.equal((await profile({avatar:'bm90IGFuIGltYWdl'})).status,400);
  const changed=nextState(host.ws);
  const saved=await profile({about:'Автономный профиль',customStatus:'В игре',status:'away',avatarColor:'#123456',avatar:PROFILE_AVATAR,animatedAvatar:GIF});
  assert.equal(saved.status,200,saved.data.error);
  const hostState=await changed;
  const person=hostState.users.find(p=>p.identity===guest.identity);
  assert.equal(person.about,'Автономный профиль');
  assert.equal(person.status,'away');
  assert.match(person.avatar,/^[a-f0-9]{64}\.webp$/);
  assert.match(person.animatedAvatar,/^[a-f0-9]{64}\.gif$/);
  const config=JSON.parse(require('node:fs').readFileSync(vc.temp+'/server-config.json','utf8'));
  assert.ok(!JSON.stringify(config).includes(AVATAR));
  assert.equal((await vc.request('/api/asset/'+person.avatar)).status,401);
  const asset=await vc.request('/api/asset/'+person.avatar,undefined,{'X-VC-Password':vc.config.password});
  assert.equal(asset.status,200);
  assert.equal(asset.headers['content-type'],'image/webp');
  assert.ok(asset.data.equals(Buffer.from(PROFILE_AVATAR,'base64')));
  assert.equal((await vc.request('/api/manage',{ticket:guest.ticket,action:'serverIcon',icon:AVATAR})).status,403);
  assert.equal((await vc.request('/api/manage',{ticket:host.ticket,action:'serverIcon',icon:'bm90IGFuIGltYWdl'})).status,400);
  const iconState=nextState(host.ws);
  assert.equal((await vc.request('/api/manage',{ticket:host.ticket,action:'serverIcon',icon:AVATAR})).status,200);
  assert.equal((await iconState).serverIcon,require('node:crypto').createHash('sha256').update(Buffer.from(AVATAR,'base64')).digest('hex')+'.webp');

  let hiddenState=nextState(host.ws);
  assert.equal((await profile({status:'invisible'})).status,200);
  let state=await hiddenState;
  assert.ok(!state.users.some(p=>p.identity===guest.identity));
  assert.equal(state.onlineCount,1);
  assert.equal((await vc.request('/api/health')).data.onlineCount,1);
  assert.equal((await vc.request('/api/token',{password:ownerPassword,encryptedMedia:true,identity:host.identity,ticket:host.ticket,roomId:'main'})).status,200);
  let roomState=nextState(host.ws);
  host.ws.send(JSON.stringify({type:'presence',roomId:'main'}));
  await roomState;
  assert.equal((await vc.request('/api/token',{password:vc.config.password,encryptedMedia:true,identity:guest.identity,ticket:guest.ticket,roomId:'main'})).status,200);
  roomState=nextState(host.ws);
  guest.ws.send(JSON.stringify({type:'presence',roomId:'main'}));
  state=await roomState;
  assert.ok(state.users.some(p=>p.identity===guest.identity&&p.roomId==='main'));
  hiddenState=nextState(host.ws);
  guest.ws.send(JSON.stringify({type:'presence',roomId:null}));
  state=await hiddenState;
  assert.ok(!state.users.some(p=>p.identity===guest.identity));

  assert.ok(require('node:fs').existsSync(vc.temp+'/profile-assets/'+person.avatar));
  assert.equal((await vc.request('/api/manage',{ticket:host.ticket,action:'serverIcon',icon:''})).status,200);
  assert.equal((await profile({status:'online',avatar:'',animatedAvatar:''})).status,200);
  const cleaned=JSON.parse(require('node:fs').readFileSync(vc.temp+'/server-config.json','utf8'));
  assert.ok(!cleaned.profiles[guest.identity].avatar&&!cleaned.profiles[guest.identity].animatedAvatar);
  assert.ok(!require('node:fs').existsSync(vc.temp+'/profile-assets/'+person.avatar));
  host.ws.close();guest.ws.close();
});

test('ephemeral room mini-chat supports text, WebP images, access checks and rate limiting', { timeout: 25000 }, async (t) => {
  const vc = fixture(28150);
  t.after(() => vc.dispose());
  await vc.start();
  const ownerPassword = new URL(vc.ownerInvite).searchParams.get('p');
  const host = await signed(vc, ownerPassword);
  const guest = await signed(vc, vc.config.password);
  t.after(() => { host.ws.close(); guest.ws.close(); });

  // Lobby membership and a reserved slot are both insufficient for chat.
  const body = { ticket:guest.ticket, roomId:'main', text:'Без голоса' };
  assert.equal((await vc.request('/api/room-chat', body)).status,403);
  assert.equal((await vc.request('/api/room-chat/history',body)).status,403);
  const grant = await vc.request('/api/token',{...body,identity:guest.identity,password:vc.config.password,encryptedMedia:true});
  assert.equal(grant.status,200);
  assert.ok([403,503].includes((await vc.request('/api/room-chat',body)).status));

  // Closed room denies guest chat access
  assert.equal((await vc.request('/api/manage', { ticket: host.ticket, action: 'create', name: 'Закрытая' })).status, 200);
  const cfg = JSON.parse(require('node:fs').readFileSync(vc.temp + '/server-config.json', 'utf8'));
  const closedRoom = cfg.rooms.find(r => r.name === 'Закрытая');
  assert.equal((await vc.request('/api/manage', { ticket: host.ticket, action: 'access', room: closedRoom.id, allowed: ['closed'], limit: 0, bitrate: 128 })).status, 200);
  assert.equal((await vc.request('/api/manage', { ticket: host.ticket, action: 'access', room: closedRoom.id, allowed: ['closed'], limit: 0, bitrate: 999 })).status, 400);
  const cfg2 = JSON.parse(require('node:fs').readFileSync(vc.temp + '/server-config.json', 'utf8'));
  assert.equal(cfg2.rooms.find(r => r.id === closedRoom.id).bitrate, 128);
  assert.equal((await vc.request('/api/room-chat', { ticket: guest.ticket, roomId: closedRoom.id, text: 'secret' })).status, 403);
  assert.equal((await vc.request('/api/room-chat/history', { ticket: guest.ticket, roomId: closedRoom.id })).status, 403);

  const { RoomChatStore } = require('./load-ts.cjs')('server/src/roomChat.ts');
  const chat = new RoomChatStore();
  const who = {identity:guest.identity,name:'Гость',canDelete:()=>false};
  const other = {identity:host.identity,name:'Владелец',canDelete:()=>true};
  const events=[];
  const request = (op,body={},actor=who) => chat.run(op,'main',actor,body,event=>events.push(event));
  assert.equal(request('send',{image:'bm90IGFuIGltYWdl'}).status,400);
  assert.equal(request('send',{text:'   '}).status,400);
  const sent = request('send',{text:'Привет https://example.com',image:PROFILE_AVATAR,preview:AVATAR});
  const id = sent.body.id;
  assert.equal(events[0].message.text,'Привет https://example.com');
  assert.equal(events[0].message.image,AVATAR);
  assert.equal(request('image',{id}).body.image,PROFILE_AVATAR);
  assert.equal(request('history').body.messages[0].id,id);
  const reply=request('send',{replyTo:id,text:'@Гость ответ'},other).body.id;
  assert.equal(request('delete',{id:reply}).status,403);
  assert.equal(request('reaction',{id,reaction:'👍'},other).status,200);
  assert.deepEqual(request('history').body.messages[0].reactions['👍'],[other.identity]);
  assert.equal(request('delete',{id},other).status,200);
  assert.equal(request('image',{id}).status,404);
  assert.equal(request('delete',{id:reply},other).status,200);
  for(let n=0;n<55;n++)request('send',{text:String(n)});
  assert.equal(request('history').body.messages.length,50);
  chat.clear('main');
  assert.equal(request('history').body.messages.length,0);
  for(let i=0;i<6;i++)assert.equal(chat.allow(who.identity,false),true);
  assert.equal(chat.allow(who.identity,false),false);
});
