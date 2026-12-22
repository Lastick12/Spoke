import { useEffect, useState } from 'react';
import {Roles,RoomAccess} from './Roles';
import type {Badge} from '../types';
import {
  Ban, ClipboardList, Link, Mic, MicOff, MonitorOff, MonitorUp, PhoneOff,
  Settings, Shield, Trash2, UserMinus, UserRoundCheck, Users, Volume2, X,
} from 'lucide-react';
import { Dialog } from './Dialog';
import { post, ServerError } from '../network/endpoints';
import { AssetImage } from './Avatar';
import { encodedDataUrl, resizeWebP } from '../imageAssets';
import type { ParticipantPresence, ServerSession, RoomInfo } from '../types';
import './management.css';

const tabs = ['Общие', 'Комнаты', 'Приглашения', 'Участники', 'Журнал','Роли','Блокировки'];
const tabIcons = [Settings, Volume2, Link, Users, ClipboardList, Shield, Ban];
const roles = { owner: 'Владелец', admin: 'Администратор', guest: 'Гость' };
type Person = Pick<ParticipantPresence,'identity'|'name'|'role'|'rank'|'mic'|'screen'> & { banned?: boolean; blockIp?: boolean };
type Snapshot = {
  days: number; expires: number; people: Person[]; restrictions: Person[];
  history: { time: number; actor: keyof typeof roles; action: string; target: string }[];
};
type Command = { [key:string]:unknown; action: string; name?: string; days?: number; room?: string; identity?: string; enabled?: boolean; blockIp?: boolean };
export const canModerate = (session:ServerSession,p:Person,rank=999)=>session.secureRoles && rank<(p.rank??999) && p.role!=='owner';

export function Actions({ person: p, run,can }: {can:(k:string)=>boolean; person: Person; run: (cmd: Command) => void }) {
  const identity = p.identity;
  return <div className="mod-actions">
    {p.banned ? can('ban')&&<button onClick={() => run({ action: 'unban', identity })}><UserRoundCheck size={16}/>Разбанить</button> : <>
      {can('mic')&&<button onClick={() => run({ action: 'mic', identity, enabled: !p.mic })}>
        {p.mic ? <Mic size={16}/> : <MicOff size={16}/>}{p.mic ? 'Разрешить микрофон' : 'Запретить микрофон'}
      </button>}
      {can('screen')&&<button onClick={() => run({ action: 'screen', identity, enabled: !p.screen })}>
        {p.screen ? <MonitorUp size={16}/> : <MonitorOff size={16}/>}{p.screen ? 'Разрешить показ' : 'Запретить показ'}
      </button>}
      {can('kick')&&<button onClick={() => run({ action: 'kick', identity })}><UserMinus size={16}/>Исключить</button>}
      {can('disconnect')&&<button onClick={()=>run({action:'disconnect',identity})}><PhoneOff size={16}/>Отключить от голоса</button>}
      {can('ban')&&<button className="mod-danger" onClick={() => run({ action: 'ban', identity })}><Ban size={16}/>Заблокировать…</button>}
    </>}
  </div>;
}

function NameForm({ value, save, max = 32, busy, add }: {
  value: string; save: (v: string) => Promise<boolean>; max?: number; busy: boolean; add?: boolean;
}) {
  const [name, setName] = useState(value);
  useEffect(() => setName(value), [value]);
  return <form className="manage-line" onSubmit={async e => {
    e.preventDefault();
    if (await save(name.trim()) && add) setName('');
  }}>
    <input type="text" aria-label={add ? 'Новая комната' : value} placeholder="Новая комната" maxLength={max} value={name} onChange={e => setName(e.target.value)}/>
    <button className="btn-ghost" disabled={busy || !name.trim() || name.trim() === value}>{add ? 'Создать' : 'Сохранить'}</button>
  </form>;
}

function ServerIconSettings({session,token,run,busy}:{session:ServerSession;token?:string;busy:boolean;run:(cmd:Command)=>Promise<boolean>}){
 const [draft,setDraft]=useState<string>();
 const [error,setError]=useState('');
 return <div className="server-icon-settings"><div className="server-icon-preview">{draft?<img src={encodedDataUrl(draft)} alt=""/>:<AssetImage session={session} token={token} fallback={null}/>}</div>
 <div><strong>Иконка сервера</strong><p>Квадратное изображение, до 20 КБ после сжатия.</p><div className="manage-line">
 <label className="btn-ghost file-button">Выбрать<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={async e=>{const file=e.target.files?.[0];if(file){try{setDraft((await resizeWebP(file,128,128,20*1024)).base64);setError('')}catch(err){setError(err instanceof Error?err.message:'Не удалось обработать изображение.')}}e.target.value=''}}/></label>
 {draft!==undefined&&<button className="btn-primary" disabled={busy} onClick={async()=>{if(await run({action:'serverIcon',icon:draft}))setDraft(undefined)}}>Сохранить</button>}
 {(token||draft)&&<button className="btn-ghost" disabled={busy} onClick={async()=>{if(await run({action:'serverIcon',icon:''}))setDraft(undefined)}}>Убрать</button>}
 </div>{error&&<p className="mod-danger">{error}</p>}</div></div>;
}

export function Management({ session, rooms, identity, serverName, serverIcon, onClose, rotated, initialBan, badges,rank,can,initialTab,focusRoom,remove,owner }: {
  owner:Badge; serverIcon?:string;
  session: ServerSession; rooms: RoomInfo[]; identity: string; serverName: string;
  onClose: () => void; rotated: (password: string, mediaKey: string) => Promise<void>;
  initialBan?: Person; badges:Badge[];rank:number;can:(k:string)=>boolean;initialTab:number;focusRoom?:string;remove?:RoomInfo;
}) {
  const [tab, select] = useState(initialBan ? 3 : initialTab);
  const [info, setInfo] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, ask] = useState<{ cmd: Command; title: string; text: string } | null>(remove?{cmd:{action:'delete',room:remove.id},title:'Удалить комнату',text:remove.name}:initialBan ?
    { cmd: { action: 'ban', identity: initialBan.identity }, title: 'Заблокировать', text: initialBan.name } : null);
  const { baseUrl, password } = session;
  useEffect(() => {
    const abort = new AbortController();
    post(baseUrl, '/api/manage', { ticket:session.ticket, action:'list' }, abort.signal)
      .then(data => { if (!abort.signal.aborted) setInfo(data); })
      .catch(() => { if (!abort.signal.aborted) setError('Не удалось загрузить настройки.'); });
    return () => abort.abort();
  }, [baseUrl, password, tab]);

  async function run(cmd: Command) {
    if (busy) return false;
    setBusy(true); setError('');
    try {
      {
        const data = await post(baseUrl, '/api/manage', { ticket:session.ticket,...cmd });
        if(cmd.action==='prepareTransfer'){
          ask({cmd:{...cmd,action:'transfer',code:data.code},title:'Подтверждаю передачу',text:'Последнее подтверждение. '+confirm?.text+' Вы потеряете права владельца. Старые ссылки владельца перестанут действовать.'});
          return true;
        }
        if(cmd.action==='transfer'){onClose();return true}
        if (cmd.action === 'rotate') await rotated(data.password, data.mediaKey);
        else setInfo(data);
      }
      ask(null);
      return true;
    } catch (e) {
      setError(e instanceof ServerError ? e.message : 'Не удалось сохранить. Проверьте соединение.');
      return false;
    } finally { setBusy(false); }
  }
  const people = new Map((info?.people || []).map(p => [p.identity, p]));
  for (const p of info?.restrictions || []) people.set(p.identity, { ...people.get(p.identity), ...p });
  return <Dialog onClose={() => { if (!busy) onClose(); }}>
    <div className="modal manage" onClick={e => e.stopPropagation()}>
      <header className="modal-header"><h2 id="dialog-title">Управление сервером{!confirm && <> <span className="nav-crumb">/</span> {tabs[tab]}</>}</h2>
        <button className="icon-btn" disabled={busy} onClick={onClose} aria-label="Закрыть"><X size={18}/></button>
      </header>
      <div className={confirm ? 'manage-confirm' : 'settings-layout'}>
        {!confirm && <nav className="manage-tabs settings-nav">{tabs.map((t,i) => {
          if (i !== 3 && !can(['server','rooms','invites','','journal','roles','ban'][i])) return null;
          const Icon = tabIcons[i];
          return <button key={t} disabled={busy} aria-pressed={i === tab} className={i === tab ? 'active' : ''}
            onClick={() => { select(i); setError(''); }}><Icon size={16}/>{t}</button>;
        })}</nav>}
        <div className="modal-body" key={tab}>
        {error && <div role="alert" className="error-box">{error}</div>}
        {confirm ? <>
          <h3>{confirm.title}?</h3><p>{confirm.text}</p>
          {confirm.cmd.action === 'ban' && <label><input type="checkbox" checked={!!confirm.cmd.blockIp}
            onChange={e => ask({ ...confirm, cmd: { ...confirm.cmd, blockIp: e.target.checked } })}/> Также заблокировать IP. Это может затронуть других людей в той же сети.</label>}
          <div className="manage-line"><button className="btn-ghost" disabled={busy} onClick={() => ask(null)}>Отмена</button>
            <button className="btn-danger" disabled={busy} onClick={() => run(confirm.cmd)}>{confirm.title}</button></div>
        </> : !info ? !error && 'Загрузка…' : <>
          {tab === 0 && <><h3>Название сервера</h3><NameForm value={serverName} max={48} busy={busy} save={name => run({ action: 'rename', name })}/>
            <ServerIconSettings session={session} token={serverIcon} busy={busy} run={run}/>
            <p>Ваши права · {rank<0?owner.name:badges[rank]?.name}</p></>}
          {tab === 1 && <>
            {rooms.slice().sort((a,b)=>Number(b.id===focusRoom)-Number(a.id===focusRoom)).map(r => <section key={r.id}><div className="manage-line"><NameForm busy={busy} value={r.name} save={name => run({ action: 'room', room: r.id, name })}/>
              {rooms.length>1 && <button className="icon-btn mod-danger" title="Удалить комнату" onClick={() => ask({ cmd: { action: 'delete', room: r.id }, title: 'Удалить комнату', text: r.name })}><Trash2 size={16}/></button>}</div><RoomAccess room={r} badges={badges} run={c=>run(c as Command)}/></section>)}
            <NameForm add value="" busy={busy} save={name => run({ action: 'create', name })}/>
          </>}
          {tab === 2 && <>
            <h3>Срок приглашений</h3>
            <div className="manage-tabs">{[7,30,0].map(days => <button disabled={busy} key={days} aria-pressed={info.days === days}
              onClick={() => run({ action: 'days', days })}>{days ? days + ' дней' : 'Бессрочно'}</button>)}</div>
            <p>{info.expires ? 'Вход до ' + new Date(info.expires).toLocaleString('ru-RU') : 'Ссылки действуют до отзыва.'} Смена срока применяется ко всем ссылкам с этого момента.</p>
            {rank===-1 && <button className="btn-ghost mod-danger" disabled={busy}
              onClick={() => ask({ cmd: { action: 'rotate' }, title: 'Заменить приглашения', text: 'Все участники отключатся. Ключ шифрования изменится. Для повторного входа раздайте новые ссылки.' })}>Заменить приглашения…</button>}
          </>}
          {tab===5&&<Roles session={session} owner={owner} badges={badges} rank={rank} can={can} run={c=>run(c as Command)}/>}
          {(tab === 3||tab===6) && <fieldset disabled={busy}>
            {[...people.values()].filter(p=>tab===6?p.banned||p.mic||p.screen:!p.banned).map(p => <section key={p.identity}>
              <strong>{p.name}</strong> <small>{p.identity.slice(0,8)}</small> · {p.role==='owner'?owner.name:badges[p.rank??-1]?.name||'Участник'}{p.identity === identity && ' · Вы'}
              <p>{[p.banned && (p.blockIp ? 'Заблокирован с IP' : 'Заблокирован'),p.mic && 'Микрофон запрещён',p.screen && 'Показ запрещён'].filter(Boolean).join(' · ')}</p>
              {rank===-1&&tab===3&&p.role!=='owner'&&p.identity!==identity&&<button className="btn-ghost mod-danger" onClick={()=>ask({cmd:{action:'prepareTransfer',identity:p.identity},title:'Передать владение',text:'Новый владелец — '+p.name+' ('+p.identity.slice(0,8)+'). Права будут привязаны к этому устройству. Сервер продолжит работать на прежнем ПК.'})}>Передать владение…</button>}
              {identity !== p.identity && canModerate(session,p,rank) && <Actions can={can} person={p} run={cmd => cmd.action === 'ban' ?
                ask({ cmd, title: 'Заблокировать', text: p.name }) : void run(cmd)}/>}
            </section>)}
          </fieldset>}
          {tab === 4 && (info.history.length ? info.history.map((h,i) => <section key={i}>
            <strong>{h.action}</strong> · {h.target}<p>{new Date(h.time).toLocaleString('ru-RU')} · {roles[h.actor]}</p>
          </section>) : <p>Пока нет действий.</p>)}
          {tab === 6 && ![...people.values()].some(p => p.banned || p.mic || p.screen) && <p>Сейчас нет ограничений и блокировок.</p>}
        </>}
        </div>
      </div>
    </div>
  </Dialog>;
}
