import type {ServerConfig,Role,RoomDefinition} from './config.js';
export const rights = ['admin','server','roles','rooms','invites','journal','move','disconnect','mic','screen','kick','ban','messages','join','speak','share'];
export type Badge = {id:string; name:string; color:string; separate:boolean; rights:string[]; icon?:string};
export const defaults:Badge[]=[
 {id:'admin',name:'Администратор',color:'#f9ad77',separate:true,rights:['admin']},
 {id:'mod',name:'Модератор',color:'#65d6ac',separate:true,rights:['move','disconnect','mic','screen','kick','ban','messages']},
 {id:'all',name:'Участник',color:'',separate:false,rights:['join','speak','share']}
];
export function rules(c:ServerConfig){
 function forUser(id:string,role:Role){
  const badges=c.badges.filter(b=>b.id==='all'||c.members[id]?.includes(b.id));
  const owner=role==='owner';
  const admin=owner||badges.some(b=>b.rights.includes('admin'));
  const can=(p:string)=>admin||badges.some(b=>b.rights.includes(p));
  const rank=owner?-1:c.badges.indexOf(badges[0]);
  return {can,rank,admin,ids:badges.map(b=>b.id),allows:(room:RoomDefinition)=>admin||can('join')&&(!room.allowed?.length||badges.some(b=>room.allowed!.includes(b.id)))};
 }
 return forUser;
}
