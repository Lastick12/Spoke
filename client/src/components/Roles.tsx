import {useState} from 'react';
import { ChevronDown, Crown, HeadphoneOff, MicOff, Volume2 } from 'lucide-react';
import type {Badge,ParticipantPresence,RoomInfo,ServerSession} from '../types';
import {AssetImage,Avatar} from './Avatar';
import {encodedDataUrl,resizeWebP} from '../imageAssets';
const labels:Record<string,string>={admin:'Администратор',server:'Настройки сервера',roles:'Управление ролями',rooms:'Управление комнатами',invites:'Срок приглашений',journal:'Журнал',move:'Перемещение',disconnect:'Отключение от голоса',mic:'Запрет микрофона',screen:'Запрет показа',kick:'Исключение',messages:'Удаление сообщений',ban:'Блокировка',join:'Вход в комнаты',speak:'Микрофон',share:'Показ экрана'};
export type Run=(cmd:Record<string,unknown>)=>unknown;
export function badgeColor(p:ParticipantPresence, badges:Badge[],owner:Badge){
 return p.role==='owner'?owner.color:badges.find(b=>p.badges?.includes(b.id)&&b.color)?.color||undefined;
}
export function roleColorStyle(color?:string):React.CSSProperties|undefined{
 return color?({'--role-color':color} as React.CSSProperties):undefined;
}
export function Roles({badges,rank,run,can,owner,session}:{session:ServerSession;owner:Badge;badges:Badge[];rank:number;run:Run;can:(p:string)=>boolean}){
 const [id,select]=useState(''),[edit,set]=useState<Badge>({id:'',color:'#87afff',name:'',separate:false,rights:[]}),[iconDraft,setIcon]=useState<string>();
 const blank:Badge={id:'',name:'',color:'#87afff',separate:false,rights:[]};
 return <><div className="role-list">{[owner,...badges,blank].map((r,i)=><button key={r.id} style={roleColorStyle(r.color)} className="btn-ghost" aria-pressed={id===r.id}
 draggable={rank<0&&r.id!=='owner'&&!!r.id&&r.id!=='all'} onDragStart={e=>e.dataTransfer.setData('role',r.id)}
 onDragOver={e=>e.preventDefault()} onDrop={e=>{const badge=e.dataTransfer.getData('role');if(badge&&r.id&&r.id!=="owner")run({action:'sortBadge',badge,before:r.id})}}
 onClick={()=>{select(r.id);set(r);setIcon(undefined)}}><AssetImage session={session} token={r.icon} className="badge-icon" fallback={null}/>{r.name||'+ Новая роль'}</button>)}</div>
 <fieldset disabled={id==='owner'?rank!==-1:!!id&&badges.findIndex(r=>r.id===id)<=rank}>
 <div className="manage-line"><input type="color" value={edit.color||'#ffffff'} onChange={e=>set({...edit,color:e.target.value})}/><input type="text" maxLength={32} placeholder="Название роли" value={edit.name} onChange={e=>set({...edit,name:e.target.value})}/></div>
 <div className="role-icon-editor">{iconDraft?<img className="badge-icon-preview" src={encodedDataUrl(iconDraft)} alt=""/>:<AssetImage session={session} token={edit.icon} className="badge-icon-preview" fallback={<span>Иконка роли</span>}/>}<label className="btn-ghost file-button">Выбрать<input type="file" accept="image/png,image/jpeg,image/webp" onChange={async e=>{const file=e.target.files?.[0];if(file)setIcon((await resizeWebP(file,64,64,20*1024)).base64);e.target.value=''}}/></label>
 {(edit.icon||iconDraft)&&<button className="btn-ghost" onClick={()=>{set({...edit,icon:undefined});setIcon('')}}>Убрать</button>}</div>
 <label><input type="checkbox" checked={edit.separate} onChange={e=>set({...edit,separate:e.target.checked})}/> Показывать участников отдельно</label>
 {id==='owner'?<p>Владелец всегда имеет полный доступ и высший приоритет.</p>:<div className="rights">{Object.entries(labels).map(([v,label])=><label key={v}><input type="checkbox" disabled={!can(v)} checked={edit.rights.includes(v)} onChange={e=>set({...edit,rights:e.target.checked?[...edit.rights,v]:edit.rights.filter(x=>x!==v)})}/> {label}</label>)}</div>}
 <div className="manage-line"><button className="btn-primary" disabled={!edit.name.trim()} onClick={async()=>{const {icon,...data}=edit;if(await run({...data,...(iconDraft!==undefined?{icon:iconDraft}:{}),badge:id,action:id==='owner'?'ownerStyle':'badge'})&&!id)set(blank)}}>{id?'Сохранить':'Создать'}</button>
 {rank<0&&id&&id!=='all'&&id!=='owner'&&<button className="btn-danger" onClick={async()=>{if(await run({action:'dropBadge',badge:id})){select('');set(blank)}}}>Удалить</button>}</div>
 </fieldset></>
}
export function RoomAccess({room,badges,run,expanded}:{expanded?:boolean;room:RoomInfo;badges:Badge[];run:Run}){
 const [allowed,set]=useState(room.allowed||[]),[limit,num]=useState(room.limit||0),[bitrate,setBitrate]=useState(room.bitrate||96);
 const body = <div className="room-access-body">
  <div className="room-access-grid">
   <label className="field"><span>Битрейт голоса</span>
    <select value={bitrate} onChange={e=>setBitrate(Number(e.target.value))}>
     <option value={64}>64 кбит/с · Стандарт</option>
     <option value={96}>96 кбит/с · Высокий</option>
     <option value={128}>128 кбит/с · Студийный</option>
    </select>
   </label>
   <label className="field"><span>Лимит мест (0 — без лимита)</span>
    <input type="number" min={0} max={999} value={limit} onChange={e=>num(Math.max(0,Math.min(999,Number(e.target.value)||0)))}/>
   </label>
  </div>
  <div className="room-access-roles">
   <span className="hig-section-label">Доступ по ролям</span>
   <p className="help-text">Если ничего не выбрано, вход открыт для всех участников.</p>
   <div className="rights">{[...badges,{id:'closed',name:'Только администрация'}].map(b=><label key={b.id}><input type="checkbox" checked={allowed.includes(b.id)} onChange={e=>set(e.target.checked?b.id==='closed'?['closed']:[...allowed.filter(x=>x!=='closed'),b.id]:allowed.filter(x=>x!==b.id))}/><span>{b.name}</span></label>)}</div>
  </div>
  <div className="room-access-actions"><button type="button" className="btn-primary btn-xs" onClick={()=>run({action:'access',room:room.id,allowed,limit,bitrate})}>Применить</button></div>
 </div>;
 if (expanded) return <div className="room-access-panel">{body}</div>;
 return <details className="room-access-details"><summary>Настройки и доступ · {room.bitrate || 96} кбит/с{room.limit ? ` · до ${room.limit}` : ''}</summary>{body}</details>;
}
export function Members({users,badges,rooms,menu,drag,owner,session}:{session:ServerSession;owner:Badge;users:ParticipantPresence[];badges:Badge[];rooms:RoomInfo[];menu:(e:React.MouseEvent,p:ParticipantPresence)=>void;drag:(p:ParticipantPresence)=>React.HTMLAttributes<HTMLElement>}){
 const groups = [...(owner.separate ? [owner] : []), ...badges.filter(b => b.separate), {id:'rest', name:'В сети'}];
 const grouped = new Map<string, ParticipantPresence[]>();
 for (const p of users) {
   const group = p.role === 'owner' ? (owner.separate ? owner.id : 'rest')
     : badges.find(b => b.separate && p.badges?.includes(b.id))?.id || 'rest';
   if (!grouped.has(group)) grouped.set(group, []);
   grouped.get(group)!.push(p);
 }
 return <aside className="members" aria-label="Участники">
   <strong>Участники <span>{users.length}</span></strong>
   {!users.length && <p className="no-results">Участники не найдены</p>}
   {groups.map(group => {
     const people = grouped.get(group.id);
     if (!people) return null;
     return <details key={group.id} open>
       <summary><ChevronDown size={14}/><span>{group.name}</span> — {people.length}</summary>
       {people.map(p => {
         const badge = p.role === 'owner' ? owner : badges.find(b => p.badges?.includes(b.id));
         const room = rooms.find(r => r.id === p.roomId);
         const roleName = badge && !badge.separate && badge.id !== 'all' ? badge.name : '';
         const subtitle = p.customStatus || [roleName, room?.name].filter(Boolean).join(' · ') || badge?.name;
         return <div key={p.identity} className="member-row" {...drag(p)} onContextMenu={e => menu(e,p)}>
           <Avatar person={p} session={session} speaking={p.speaking} showStatus/>
           <div className="person-summary">
             <div className="member-heading"><b title={p.name} style={roleColorStyle(badgeColor(p,badges,owner))}>{p.name}</b>
               {badge?.icon ? <AssetImage session={session} token={badge.icon} className="badge-icon" fallback={null}/>
                 : p.role === 'owner' && <Crown size={14} className="owner-crown" aria-label="Владелец"/>}
             </div>
             {subtitle && <small title={subtitle}>
               {!p.customStatus && room && <Volume2 size={13}/>}<span>{subtitle}</span>
             </small>}
           </div>
           {p.streaming && <span className="live-pill">В эфире</span>}
           {p.deafened ? <HeadphoneOff size={15}/> : p.muted && <MicOff size={15}/>}
         </div>;
       })}
     </details>;
   })}
 </aside>
}
