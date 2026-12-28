import React, { useEffect, useState } from 'react';
import { ChevronRight, Radar, X } from 'lucide-react';
import type { NearbyServer, SavedServer } from '../types';

export function ArchiveForm({ id, close, restored }: {id?:string; close:()=>void; restored?:(id:string)=>void}) {
  const [password,setPassword]=useState('');
  const [repeat,setRepeat]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [done,setDone]=useState(false);
  const submit=async()=>{
    setError('');
    if (busy) return;
    if(password.trim().length<12) return setError('Введите не менее 12 символов.');
    if(id && password!==repeat) return setError('Пароли не совпадают.');
    setBusy(true);
    try {
      if(id) {
        if(await window.vcAPI!.backupHost(id,password)) {
          setDone(true);setPassword('');setRepeat('');
        }
      } else {
        const result=await window.vcAPI!.restoreHost(password);
        if(result) restored?.(result);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': Error: /,'') : 'Не удалось открыть файл.');
    } finally {setBusy(false);}
  };
  return <form className="backup-fields" onSubmit={e=>{e.preventDefault();void submit();}}>
    {done ? <strong role="status">Копия сохранена</strong> : <>
      <p className="help-text">{id ? 'Копия содержит комнаты, роли, профили участников и ключи сервера. Придумайте отдельный пароль. Без него восстановить сервер нельзя.' :
        'Откройте свою копию .spoke. Сервер появится в списке остановленным. Доступ из интернета и автозапуск выключены. Сначала остановите старый экземпляр.'}</p>
      <label className="field">{id?'Пароль копии':'Пароль от копии'}
        <input type="password" autoComplete="new-password" value={password} autoFocus disabled={busy} maxLength={256}
          placeholder="Не менее 12 символов" onChange={e=>setPassword(e.target.value)}/></label>
      {id && <label className="field">Повторите пароль<input type="password" autoComplete="new-password"
        disabled={busy} maxLength={256} value={repeat} onChange={e=>setRepeat(e.target.value)}/></label>}
      {error && <div role="alert" className="error-box">{error}</div>}
      <button className="btn-primary" type="submit" disabled={busy}>{busy?'Подождите…':id?'Сохранить копию':'Выбрать файл и восстановить'}</button>
    </>}
    <button className="link-btn" type="button" disabled={busy} onClick={close}>{done?'Готово':'Назад'}</button>
  </form>;
}

export function NearbyList({saved,choose,close}:{saved:SavedServer[];choose:(server:NearbyServer)=>void;close:()=>void}) {
  const [results,set]=useState<NearbyServer[]>([]);
  const [message,note]=useState('');
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let active=true;
    note('Ищу серверы…');
    window.vcAPI!.discover().then(list=>{
      if(!active)return;
      set(list);
      note(list.length?'Для входа нужен сохранённый доступ или приглашение.':'Серверов не видно. Проверьте, что вы в одной сети и хозяин разрешил поиск.');
    }).catch(()=>{if(active)note('Не удалось начать поиск. Проверьте подключение к локальной сети.');});
    return ()=>{active=false;};
  },[attempt]);
  return <section className="modal add-server-dialog">
    <header className="modal-header"><h2 id="dialog-title">В локальной сети</h2><button className="icon-btn" onClick={close} title="Закрыть"><X size={18}/></button></header>
    <div className="modal-body add-server-options">
      <p className="nearby-note" role="status">{message}</p>
      {results.map(server=><button type="button" key={server.fingerprint} onClick={()=>choose(server)}>
        <span><Radar size={20}/></span><strong>{server.name}</strong>
        <small>{saved.some(s=>s.fingerprint===server.fingerprint)?'Сохранённый сервер':'По приглашению'}</small><ChevronRight size={17}/></button>)}
      <div><button className="btn-ghost btn-xs" onClick={()=>retry(attempt+1)} disabled={message==='Ищу серверы…'}>Повторить поиск</button></div>
    </div>
  </section>;
}
