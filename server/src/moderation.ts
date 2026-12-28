import { randomUUID } from 'node:crypto';
import { RoomServiceClient, TokenVerifier, TrackSource } from 'livekit-server-sdk';
import {rules} from './roles.js';
import type { Restriction, Role, ServerConfig } from './config.js';

const rank = { owner: 2, admin: 1, guest: 0 };
export function superior(actor: Role, target: Role) {
  return rank[actor] > rank[target];
}

export function moderation(config: ServerConfig) {
  const service = new RoomServiceClient('http://127.0.0.1:' + config.livekitPort, config.apiKey, config.apiSecret);
  const verifier = new TokenVerifier(config.apiKey, config.apiSecret);
  const tickets = new Map<string, { role: Role; id: string; ip: string; name: string; room: string; lastSeen: number }>();
  const rule = (identity: string) => config.restrictions.find(r => r.identity === identity);
  function applies(identity: string, role: Role) {
    const r = rule(identity);
    return r && !superior(role, r.role) ? r : undefined;
  }
  function blocked(identity: string, ip: string, role: Role) {
    if (role === 'owner') return false;
    return config.restrictions.some(r => r.banned && ((identity !== '' && r.identity === identity) || r.ip === ip && !rules(config)(identity,role).admin) && !superior(role, r.role));
  }
  function permissions(r?: Pick<Restriction,"mic"|"screen">) {
    const canPublishSources = [
      ...(!r?.mic ? [TrackSource.MICROPHONE] : []),
      ...(!r?.screen ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : []),
    ];
    return { canPublish: !!canPublishSources.length, canPublishSources, canSubscribe: true, canPublishData: false };
  }
  function issue(identity: string, name: string, ip: string, role: Role, room: string) {
    const prev = tickets.get(identity);
    const id = prev?.role === role && prev.ip === ip ? prev.id : randomUUID();
    tickets.set(identity, { role, id, ip, name, room, lastSeen: Date.now() });
    return id;
  }
  // Reject previously issued join tokens, including tokens refreshed by the SFU.
  async function accept(raw: string, ip: string) {
    const claims = await verifier.verify(raw);
    const room = claims.video?.room;
    if (!room || !claims.sub || !claims.video?.roomJoin) return false;
    if (room.startsWith('probe-') && !claims.metadata) return /^probe-(source|sink)$/.test(claims.sub) && !blocked('', ip, 'guest');
    const ticket = tickets.get(claims.sub);
    return ticket && ticket.id === claims.metadata && !blocked(claims.sub, ip, ticket.role)
      && config.rooms.some(r => r.id === room);
  }
  async function enforce(ids: Set<string>, remove: boolean, limits?:(id:string,role:Role)=>{mic:boolean;screen:boolean}) {
    for (const id of ids) {
      const t = tickets.get(id);
      if (remove) tickets.delete(id);
      else if (t) t.id = randomUUID();
    }
    const rooms = await service.listRooms(config.rooms.map(r => r.id));
    await Promise.all(rooms.map(async room => {
      const people = await service.listParticipants(room.name).catch(async err => {
        if (!(await service.listRooms([room.name])).length) return [];
        throw err;
      });
      await Promise.all(people.filter(p => ids.has(p.identity)).map(async p => {
        if (remove) {
          try { await service.removeParticipant(room.name, p.identity); }
          catch (err) {
            // The lobby close can make a cooperative client leave before the RPC arrives.
            const present = await service.listRooms([room.name]);
            if (present.length && (await service.listParticipants(room.name)).some(v => v.identity === p.identity)) throw err;
          }
          return;
        }
        const permission = permissions(limits?.(p.identity,tickets.get(p.identity)?.role||'guest')??rule(p.identity));
        const metadata = tickets.get(p.identity)?.id;
        const updated = await service.updateParticipant(room.name, p.identity, { permission, metadata });
        // Some SFU versions keep existing tracks after narrowing the allowed sources.
        for (const track of updated.tracks) {
          if (!track.muted && !permission.canPublishSources.includes(track.source)) {
            try { await service.mutePublishedTrack(room.name, p.identity, track.sid, true); }
            catch {
              const latest = await service.getParticipant(room.name, p.identity);
              if (latest.tracks.some(t => t.sid === track.sid && !t.muted))
                await service.removeParticipant(room.name, p.identity);
            }
          }
        }
      }));
    }));
  }
  return { service, rule, applies, blocked, permissions, issue, accept, enforce, tickets };
}
