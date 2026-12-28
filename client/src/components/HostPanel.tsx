import { ArchiveForm } from './HostTools';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, Copy, Loader2, Play, Plus, Server, Settings2, X } from 'lucide-react';
import { Dialog } from './Dialog';
import type { HostStatus, VcElectronAPI } from '../types';

type Props = {
  onUse?: (invite: string, hostId: string) => void;
  onStop?: (invite: string) => Promise<void>;
  disabled?: boolean;
};

type DialogProps = Props & {
  hostId?: string;
  manager?: boolean;
  onClose: () => void;
};

export function useHosts() {
  const api = window.vcAPI;
  const [hosts, setHosts] = useState<HostStatus[]>([]);
  useEffect(() => {
    if (!api?.onHost) return;
    let active = true;
    const update = (items: HostStatus[]) => { if (active) setHosts(items); };
    void api.hostStatus().then(update).catch(() => undefined);
    const off = api.onHost(update);
    return () => { active = false; off(); };
  }, [api]);
  return hosts;
}

function phaseLabel(host: HostStatus) {
  if (host.phase === 'running') return 'Работает';
  if (host.phase === 'starting') return 'Запускается';
  if (host.phase === 'stopping') return 'Останавливается';
  if (host.phase === 'error') return 'Нужна проверка';
  return host.autoStart ? 'Автозапуск включён' : 'Остановлен';
}

function LoadPanel({id}:{id:string}) {
  const [stats,set] = useState<import('../types').HostStats|null>(null);
  useEffect(()=>{
    let active=true;
    const refresh = async () => {
      if (document.hidden) return;
      const next = await window.vcAPI!.hostStats(id).catch(()=>null);
      if (active) set(next);
    };
    void refresh();
    const timer=setInterval(refresh,5000);
    return ()=>{active=false;clearInterval(timer);};
  },[id]);
  if (!stats) return null;
  const rate = (v:number) => v>=1000 ? (v/1000).toFixed(1)+' Мбит/с' : v+' кбит/с';
  return <div className="host-stats">
    <strong>В сети {stats.users} · В голосе {stats.inVoice} · Демок {stats.streams}</strong>
    <small>Занято комнат {stats.rooms} · Работает {Math.floor(stats.uptime/3600)} ч {Math.floor(stats.uptime/60)%60} мин</small>
    <small title="Оценка по данным подключённых клиентов. Без служебного трафика.">{stats.samples ?
      'Медиа · приём '+rate(stats.incoming)+' · отдача '+rate(stats.outgoing)+' ('+stats.samples+'/'+stats.inVoice+')' :
      stats.inVoice ? 'Собираю данные о трафике…' : 'Нет активных разговоров'}</small>
    <small title="Процесс управления сервером, без LiveKit">Управление · {stats.cpu}% ядра · {stats.memory} МБ</small>
  </div>;
}

function HostEditor({ host, isNew, onCreated, onClose, onUse, onStop }: {
  host?: HostStatus;
  isNew: boolean;
  onCreated: (id: string) => void;
  onClose: () => void;
  onUse?: Props['onUse'];
  onStop?: Props['onStop'];
}) {
  const api = window.vcAPI!;
  const [networks, setNetworks] = useState<Awaited<ReturnType<VcElectronAPI['hostNetworks']>>>([]);
  const [name, setName] = useState(host?.name || '');
  const [password, setPassword] = useState('');
  const [renew, setRenew] = useState(false);
  const [manual, setManual] = useState(Array.isArray(host?.selectedNetworks));
  const [selected, setSelected] = useState<string[]>(host?.selectedNetworks || []);
  const [internet, setInternet] = useState(host?.internet === true);
  const [upnp, setUpnp] = useState(host?.upnp !== false);
  const [discoverable, setDiscoverable] = useState(host?.discoverable === true);
  const [autoStart, setAutoStart] = useState(host?.autoStart === true);
  const [backup,setBackup] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const running = host?.phase === 'running';
  const busy = host?.phase === 'starting' || host?.phase === 'stopping';

  useEffect(() => {
    if (running || busy) return;
    let active = true;
    void api.hostNetworks().then(items => {
      if (!active) return;
      setNetworks(items);
      setSelected(prev => {
        if (Array.isArray(host?.selectedNetworks)) return prev.filter(ip => items.some(n => n.address === ip));
        return prev.length ? prev.filter(ip => items.some(n => n.address === ip)) : items.slice(0, 6).map(n => n.address);
      });
    }).catch(() => { if (active) setError('Не удалось получить список сетей.'); });
    return () => { active = false; };
  }, [api, running, busy]);

  const submit = async (publicAccess = internet) => {
    setError('');
    try {
      const id = await api.startHost({
        id: host?.id, name: name.trim() || 'Мой сервер', password, renew,
        addresses: manual ? selected : undefined, internet: publicAccess, upnp: publicAccess && (!manual || upnp), autoStart, discoverable,
      });
      setPassword('');
      setRenew(false);
      if (id) onCreated(id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Не удалось запустить сервер.');
    }
  };
  const stop = async () => {
    if (!host) return;
    if (host.invite) await onStop?.(host.invite);
    await api.stopHost(host.id);
    setConfirm(false);
  };

  return <>
    <header className="modal-header">
      <h2 id="dialog-title">{isNew ? 'Создать сервер' : host?.name || 'Мой сервер'}</h2>
      <button type="button" className="icon-btn" onClick={onClose} title="Закрыть"><X size={18}/></button>
    </header>
    <div className="modal-body host-body">
      {busy ? <>
        <div className="host-state"><Loader2 size={18} className="spin"/>
          {host.phase === 'starting' ? 'Запускаю сервер…' : 'Останавливаю сервер…'}</div>
        {host.phase === 'starting' && <button className="btn-ghost" onClick={() => void api.stopHost(host.id)}>Отменить</button>}
      </> : running && host.invite ? <>
        <div className="host-state"><i className="dot-online"/>Сервер работает</div>
        <p className="help-text">{host.publicMode ? 'Доступ из интернета включён.' : 'Доступ из интернета выключен.'}
          {' '}Сервер продолжит работать в свёрнутом окне и остановится при полном выходе из Spoke.</p>
        <LoadPanel id={host.id}/>
        {host.expires !== undefined && <p className="help-text">{host.expires ? 'Вход до ' + new Date(host.expires).toLocaleString('ru-RU') : 'Бессрочные приглашения'}. Срок можно изменить в управлении сервером.</p>}
        {host.warning && <p className="host-warning">{host.warning}</p>}
        {confirm ? <>
          <strong>Остановить сервер и отключить всех участников?</strong>
          <div className="host-actions">
            <button className="btn-ghost" onClick={() => setConfirm(false)}>Отмена</button>
            <button className="btn-danger host-confirm" onClick={() => void stop()}>Остановить</button>
          </div>
        </> : <>
          <p className="help-text">Одно приглашение для всех сетей. Оно содержит пароль, отправляйте его только друзьям.</p>
          <div className="host-actions">
            <button className="btn-ghost host-copy" onClick={async () => {
              try { await api.copyInvite(host.invite!); setCopied(true); }
              catch { setError('Не удалось скопировать приглашение.'); }
            }}>{copied ? <Check size={16}/> : <Copy size={16}/>}{copied ? 'Скопировано' : 'Скопировать приглашение'}</button>
            {onUse && <button className="btn-primary host-join" onClick={() => onUse(host.ownerInvite || host.invite!, host.id)}>Войти на сервер</button>}
          </div>
          <button className="link-btn host-stop" onClick={() => setConfirm(true)}>Остановить сервер</button>
        </>}
      </> : backup && host ? <ArchiveForm id={host.id} close={()=>setBackup(false)}/> : <form className="host-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
        {!isNew && <div className="host-saved-note"><Check size={15}/>Настройки и участники сохранены. Пароль вводить снова не нужно.</div>}
        <label className="field"><span>Название</span>
          <input type="text" maxLength={48} value={name} onChange={event => setName(event.target.value)} placeholder="Мой сервер"/>
        </label>
        <label className="field"><span>Пароль · необязательно</span>
          <input type="password" autoComplete="new-password" maxLength={96} value={password}
            placeholder={isNew ? 'Пусто — создать автоматически' : 'Пусто — сохранить текущий'}
            onChange={event => setPassword(event.target.value)}/>
        </label>
        {!isNew && <label className="checkbox-row">
          <input className="host-renew" type="checkbox" checked={renew} onChange={event => setRenew(event.target.checked)}/>
          Заменить приглашения и отменить прежние
        </label>}
        <div className="field">
          <span>Выбор сети</span>
          <div className="segmented">
            <button type="button" className={!manual ? 'active' : ''} onClick={() => setManual(false)}>Автоматически</button>
            <button type="button" className={manual ? 'active' : ''} onClick={() => setManual(true)}>Вручную</button>
          </div>
          {manual ? networks.map(network => <label key={network.address} className="checkbox-row host-choice">
            <input type="checkbox" checked={selected.includes(network.address)}
              disabled={selected.length >= 6 && !selected.includes(network.address)}
              onChange={event => setSelected(event.target.checked ? [...selected, network.address] : selected.filter(ip => ip !== network.address))}/>
            {network.name} <small>{network.address}</small>
          </label>) : <p className="help-text">Все доступные домашние сети и подключённые VPN, до шести сетей.</p>}
          {!networks.length && <span className="host-warning">Нет доступных частных сетей.</span>}
        </div>
        <label className="checkbox-row"><input className="host-public" type="checkbox" checked={internet}
          onChange={event => setInternet(event.target.checked)}/>Разрешить подключения из интернета</label>
        {internet && <p className="help-text">Нужен публичный адрес. {(!manual || upnp) && 'Spoke попробует открыть порты на роутере до остановки сервера.'}</p>}
        {manual && internet && <label className="checkbox-row"><input type="checkbox" checked={upnp}
          onChange={event => setUpnp(event.target.checked)}/>Открывать порты через UPnP</label>}
        <label className="checkbox-row" title="Видно название сервера. Для входа по-прежнему нужно приглашение."><input type="checkbox" checked={discoverable}
          onChange={event => setDiscoverable(event.target.checked)}/>Показывать сервер в поиске по локальной сети</label>
        <label className="checkbox-row"><input className="host-autostart" type="checkbox" checked={autoStart}
          onChange={event => setAutoStart(event.target.checked)}/>Запускать вместе со Spoke</label>
        {host?.message && <div className="error-box">{host.message}</div>}
        {host?.message && internet && !!networks.length && <button type="button" className="btn-ghost"
          onClick={() => {setInternet(false); void submit(false);}}>Запустить без интернета</button>}
        <button type="submit" className="btn-primary host-start" disabled={manual && !selected.length}>
          <Play size={16}/>{isNew ? 'Создать и запустить' : 'Сохранить и запустить'}
        </button>
        {!isNew && host?.fingerprint && <button className="link-btn host-backup" type="button" onClick={()=>setBackup(true)}>Создать резервную копию</button>}
      </form>}
      {error && <div className="error-box">{error}</div>}
    </div>
  </>;
}

export function HostDialog({ hostId, manager = false, onClose, onUse, onStop }: DialogProps) {
  const hosts = useHosts();
  const [selected, setSelected] = useState(hostId || (manager ? '' : 'new'));
  const current = selected === 'new' ? undefined : hosts.find(host => host.id === selected);
  const waiting = selected !== 'new' && !current;
  return <Dialog onClose={onClose}>
    <section className="modal host-panel">
      {manager && !selected ? <>
        <header className="modal-header">
          <h2 id="dialog-title">Мои серверы</h2>
          <button type="button" className="icon-btn" onClick={onClose} title="Закрыть"><X size={18}/></button>
        </header>
        <div className="modal-body host-body">
          <div className="host-profile-list">
            {hosts.map(host => <button type="button" className="host-profile" key={host.id} onClick={() => setSelected(host.id)}>
              <span className="saved-server-icon">{(host.name || 'SP').slice(0, 2).toUpperCase()}</span>
              <span><strong>{host.name || 'Мой сервер'}</strong><small>{phaseLabel(host)}</small></span>
              <Settings2 size={17}/>
            </button>)}
          </div>
          <button type="button" className="btn-primary" onClick={() => setSelected('new')}><Plus size={16}/>Создать сервер</button>
        </div>
      </> : waiting ? <div className="modal-body host-body"><div className="host-state"><Loader2 className="spin" size={18}/>Открываю профиль…</div></div> : <>
        {manager && <button type="button" className="link-btn host-back" onClick={() => setSelected('')}><ArrowLeft size={14}/>Все мои серверы</button>}
        <HostEditor key={selected} host={current} isNew={selected === 'new'} onCreated={setSelected}
          onClose={onClose} onUse={onUse} onStop={onStop}/>
      </>}
    </section>
  </Dialog>;
}

export function HostPanel({ onUse, onStop, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const hosts = useHosts();
  const running = hosts.some(host => host.phase === 'running');
  const busy = hosts.some(host => host.phase === 'starting' || host.phase === 'stopping');
  if (!window.vcAPI?.startHost) return null;
  return <>
    <button type="button" className={`host-trigger btn-ghost ${running ? 'hosting' : ''}`}
      disabled={disabled} onClick={() => setOpen(true)} title="Управление своими серверами">
      {busy ? <Loader2 className="spin" size={16}/> : <Server size={16}/>}
      {running ? `Работает: ${hosts.filter(host => host.phase === 'running').length}` : busy ? 'Мои серверы' : 'Мои серверы'}
    </button>
    {open && <HostDialog manager onClose={() => setOpen(false)} onUse={onUse} onStop={onStop}/>}
  </>;
}
