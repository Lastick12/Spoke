import React, { useEffect, useState } from 'react';
import { Check, Copy, Loader2, Server, X } from 'lucide-react';
import { Dialog } from './Dialog';
import type { HostStatus, VcElectronAPI } from '../types';

type Props = {
  onUse?: (invite: string) => void;
  onStop?: (invite: string) => Promise<void>;
  disabled?: boolean;
};

export function HostPanel({ onUse, onStop, disabled }: Props) {
  const api = window.vcAPI;
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<HostStatus>({ phase: 'idle' });
  const [networks, setNetworks] = useState<Awaited<ReturnType<VcElectronAPI['hostNetworks']>>>([]);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [renew, setRenew] = useState(false);
  const [manual, setManual] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [internet, setInternet] = useState(false);
  const [upnp, setUpnp] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const running = state.phase === 'running';
  const busy = state.phase === 'starting' || state.phase === 'stopping';
  useEffect(() => {
    if (!api?.onHost) return;
    let active = true;
    const update = (s: HostStatus) => {
      if (!active) return;
      setState(s);
      if (s.name) setName(s.name);
      if (s.phase !== 'running') setCopied(false);
      if (s.phase === 'idle') { setConfirm(false); setInternet(false); }
    };
    void api.hostStatus().then(update);
    const off = api.onHost(update);
    return () => { active = false; off(); };
  }, [api]);
  useEffect(() => {
    if (!open || !api || running || busy) return;
    let active = true;
    void api.hostNetworks().then(items => {
      if (!active) return;
      setNetworks(items);
      setSelected(prev => prev.length ? prev.filter(ip => items.some(n => n.address === ip)) : items.slice(0, 6).map(n => n.address));
    });
    return () => { active = false; };
  }, [open, api, running, busy]);
  if (!api?.startHost) return null;
  const close = () => { setInternet(false); setRenew(false); setOpen(false); setConfirm(false); setPassword(''); setError(''); setCopied(false); };
  const submit = async () => {
    setError('');
    try {
      await api.startHost({ name: name.trim() || 'Мой сервер', password, renew,
        addresses: manual ? selected : undefined, internet, upnp: internet && (!manual || upnp) });
      setPassword('');
      setRenew(false);
    } catch { setError('Не удалось запустить сервер.'); }
  };
  const stop = async () => {
    if (state.invite) await onStop?.(state.invite);
    await api.stopHost();
    setConfirm(false);
  };
  return <>
    <button type="button" className={`host-trigger btn-ghost ${running ? 'hosting' : ''}`}
      disabled={disabled} onClick={() => setOpen(true)} title="Управление своим сервером">
      {busy ? <Loader2 className="spin" size={16}/> : <Server size={16}/>}
      {running ? 'Сервер работает' : busy ? 'Мой сервер' : onUse ? 'Создать сервер' : 'Мой сервер'}
    </button>
    {open && <Dialog onClose={close}>
      <section className="modal host-panel">
        <header className="modal-header">
          <h2 id="dialog-title">{running || busy ? state.name : 'Создать сервер'}</h2>
          <button type="button" className="icon-btn" onClick={close} title="Закрыть"><X size={18}/></button>
        </header>
        <div className="modal-body host-body">
          {busy ? <>
            <div className="host-state"><Loader2 size={18} className="spin"/>
              {state.phase === 'starting' ? 'Запускаю сервер…' : 'Останавливаю сервер…'}</div>
            {state.phase === 'starting' && <button className="btn-ghost" onClick={stop}>Отменить</button>}
          </> : running && state.invite ? <>
            <div className="host-state"><i className="dot-online"/>Сервер работает</div>
            <p className="help-text">{state.publicMode ? 'Доступ из интернета включён.' : 'Доступ из интернета выключен.'}
              {' '}Сервер продолжит работать в свёрнутом окне и остановится при выходе из Spoke.</p>
            {state.expires && <p className="help-text">Вход по приглашениям до {new Date(state.expires).toLocaleString('ru-RU')}. Чтобы отозвать их раньше, остановите сервер и замените приглашения при запуске.</p>}
            {state.warning && <p className="host-warning">{state.warning}</p>}
            {confirm ? <>
              <strong>Остановить сервер и отключить всех участников?</strong>
              <div className="host-actions">
                <button className="btn-ghost" onClick={() => setConfirm(false)}>Отмена</button>
                <button className="btn-danger host-confirm" onClick={stop}>Остановить</button>
              </div>
            </> : <>
              <p className="help-text">Одно приглашение для всех сетей. Оно содержит пароль, отправляйте его только друзьям.</p>
              <div className="host-actions">
                <button className="btn-ghost host-copy" onClick={async () => {
                  try { await navigator.clipboard.writeText(state.invite!); setCopied(true); }
                  catch { setError('Не удалось скопировать приглашение.'); }
                }}>{copied ? <Check size={16}/> : <Copy size={16}/>}{copied ? 'Скопировано' : 'Скопировать приглашение'}</button>
                {onUse && <button className="btn-primary host-join" onClick={() => { close(); onUse(state.ownerInvite || state.invite!); }}>Подключиться</button>}
              </div>
              {state.adminInvite && <details>
                <summary>Дать права администратора</summary>
                <p className="help-text">Администратор сможет создавать и удалять комнаты. Передавайте эту ссылку только доверенному человеку.</p>
                <button className="btn-ghost" onClick={async event => {
                  const button = event.currentTarget;
                  try { await navigator.clipboard.writeText(state.adminInvite!); button.textContent = 'Скопировано'; }
                  catch { setError('Не удалось скопировать приглашение.'); }
                }}>Скопировать приглашение администратора</button>
              </details>}
              <button className="link-btn host-stop" onClick={() => setConfirm(true)}>Остановить сервер</button>
            </>}
          </> : <form className="host-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
            <label className="field"><span>Название</span>
              <input type="text" maxLength={48} value={name} onChange={e => setName(e.target.value)} placeholder="Мой сервер"/>
            </label>
            <label className="field"><span>Пароль · необязательно</span>
              <input type="password" autoComplete="new-password" maxLength={96} value={password}
                placeholder="Создать автоматически или оставить прежний" onChange={e => setPassword(e.target.value)}/>
            </label>
            <label className="checkbox-row">
              <input className="host-renew" type="checkbox" checked={renew} onChange={e => setRenew(e.target.checked)}/>
              Заменить приглашения и отменить прежние
            </label>
            <div className="field">
              <span>Выбор сети</span>
              <div className="segmented">
                <button type="button" className={!manual ? 'active' : ''} onClick={() => setManual(false)}>Автоматически</button>
                <button type="button" className={manual ? 'active' : ''} onClick={() => setManual(true)}>Вручную</button>
              </div>
              {manual ? networks.map(n => <label key={n.address} className="checkbox-row host-choice">
                <input type="checkbox" checked={selected.includes(n.address)}
                  disabled={selected.length >= 6 && !selected.includes(n.address)}
                  onChange={e => setSelected(e.target.checked ? [...selected,n.address] : selected.filter(ip => ip !== n.address))}/>
                {n.name} <small>{n.address}</small>
              </label>) : <p className="help-text">Все доступные домашние сети и подключённые VPN, до шести сетей.</p>}
              {!networks.length && <span className="host-warning">Нет доступных частных сетей.</span>}
            </div>
            <label className="checkbox-row"><input className="host-public" type="checkbox" checked={internet}
              onChange={e => setInternet(e.target.checked)}/>Разрешить подключения из интернета</label>
            {internet && <p className="help-text">Нужен публичный адрес. {(!manual || upnp) && 'Spoke попробует открыть порты на роутере до остановки сервера.'}</p>}
            {manual && internet && <label className="checkbox-row"><input type="checkbox" checked={upnp}
              onChange={e => setUpnp(e.target.checked)}/>Открывать порты через UPnP</label>}
            {state.message && <div className="error-box">{state.message}</div>}
            <button type="submit" className="btn-primary host-start" disabled={manual && !selected.length}>Запустить сервер</button>
          </form>}
          {error && <div className="error-box">{error}</div>}
        </div>
      </section>
    </Dialog>}
  </>;
}
