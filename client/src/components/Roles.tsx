import {useState} from 'react';
import type {Badge,ParticipantPresence,RoomInfo,ServerSession} from '../types';
import {AssetImage,Avatar} from './Avatar';
import {encodedDataUrl,resizeWebP} from '../imageAssets';
const labels:Record<string,string>={admin:'Администратор',server:'Настройки сервера',roles:'Управление ролями',rooms:'Управление комнатами',invites:'Срок приглашений',journal:'Журнал',move:'Перемещение',disconnect:'Отключение от голоса',mic:'Запрет микрофона',screen:'Запрет показа',kick:'Исключение',ban:'Блокировка',join:'Вход в комнаты',speak:'Микрофон',share:'Показ экрана'};
export type Run=(cmd:Record<string,unknown>)=>unknown;
export function badgeColor(p:ParticipantPresence, badges:Badge[],owner:Badge){
 return p.role==='owner'?owner.color:badges.find(b=>p.badges?.includes(b.id)&&b.color)?.color||undefined;
}
export function Roles({badges,rank,run,can,owner,session}:{session:ServerSession;owner:Badge;badges:Badge[];rank:number;run:Run;can:(p:string)=>boolean}){
 const [id,select]=useState(''),[edit,set]=useState<Badge>({id:'',color:'#87afff',name:'',separate:false,rights:[]}),[iconDraft,setIcon]=useState<string>();
 const blank:Badge={id:'',name:'',color:'#87afff',separate:false,rights:[]};
 return <><div className="role-list">{[owner,...badges,blank].map((r,i)=><button key={r.id} style={{color:r.color}} className="btn-ghost" aria-pressed={id===r.id}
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
 const [allowed,set]=useState(room.allowed||[]),[limit,num]=useState(room.limit||0);
 return <details open={expanded}><summary>Доступ и лимит · {room.name}</summary>
 <label>Мест (0 — без ограничения) <input type="number" min={0} max={999} value={limit} onChange={e=>num(+e.target.value)}/></label>
 <p>Если ничего не выбрано, вход открыт для всех.</p>
 <div className="rights">{[...badges,{id:'closed',name:'Только администрация'}].map(b=><label key={b.id}><input type="checkbox" checked={allowed.includes(b.id)} onChange={e=>set(e.target.checked?b.id==='closed'?['closed']:[...allowed.filter(x=>x!=='closed'),b.id]:allowed.filter(x=>x!==b.id))}/> {b.name}</label>)}</div>
 <button className="btn-ghost" onClick={()=>run({action:'access',room:room.id,allowed,limit})}>Применить</button></details>
}
export function Members({users,badges,rooms,menu,drag,owner,session}:{session:ServerSession;owner:Badge;users:ParticipantPresence[];badges:Badge[];rooms:RoomInfo[];menu:(e:React.MouseEvent,p:ParticipantPresence)=>void;drag:(p:ParticipantPresence)=>React.HTMLAttributes<HTMLElement>}){
 return <aside className="members"><strong>Участники · {users.length}</strong>
 {[...(owner.separate?[owner]:[]),...badges.filter(b=>b.separate),{id:'rest',name:'В сети'}].map(b=>{
 const group=users.filter(p=>(p.role==='owner'?(owner.separate?'owner':'rest'):badges.find(r=>r.separate&&p.badges?.includes(r.id))?.id||'rest')===b.id);
 return group.length?<details key={b.id} open><summary>{b.name} · {group.length}</summary>{group.map(p=><div key={p.identity} className="member-row" {...drag(p)} onContextMenu={e=>menu(e,p)}>
 <Avatar person={p} session={session} speaking={p.speaking} showStatus/>
 <div className="person-summary"><b style={{color:badgeColor(p,badges,owner)}}>{p.name}</b><small>{p.customStatus||(p.role==='owner'?owner.name:badges.find(b=>p.badges?.includes(b.id))?.name)}{p.roomId?' · '+(rooms.find(r=>r.id===p.roomId)?.name||''):''} {p.muted?' · Без микрофона':''}{p.streaming?' · Эфир':''}</small></div></div>)}</details>:null
 })}</aside>
}
