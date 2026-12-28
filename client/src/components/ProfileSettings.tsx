import React, { lazy, Suspense, useState } from 'react';
import { Camera, Trash2 } from 'lucide-react';
import type { PresenceStatus, ServerSession, UserSettings, ProfileFields } from '../types';
import { fieldsFor, profileKey, globalPatch, serverPatch } from '../profiles';
import { encodedDataUrl, prepareAvatar, prepareBanner } from '../imageAssets';
import { AVATAR_PALETTE } from '../settings';
import { Avatar, ProfileBanner } from './Avatar';

const ImageCropDialog = lazy(() => import('./ImageCropDialog').then(m => ({ default: m.ImageCropDialog })));

const statuses: { value: PresenceStatus; label: string }[] = [
  { value: 'online', label: 'В сети' },
  { value: 'away', label: 'Отошёл' },
  { value: 'dnd', label: 'Не беспокоить' },
  { value: 'invisible', label: 'Невидимый' },
];

type EditorProps = {
  settings: UserSettings;
  session: ServerSession | null;
  onChange: (patch: Partial<UserSettings>) => Promise<boolean>;
  onSaved?: () => void;
};

export function ProfileSettings(props: EditorProps) {
  const { settings, session } = props;
  const [server, selectServer] = useState('');
  const current = session ? profileKey(session) : '';
  const choices = new Map(settings.savedServers.map(s => [profileKey(s), s.label]));
  if (session) choices.set(current, session.serverName);
  const preferred = current || choices.keys().next().value || '';
  const [last, remember] = useState('');
  const select = (value: string) => {
    if (value) remember(value);
    selectServer(value);
  };
  return <div className="settings-stack profile-settings">
    {settings.displayName && <div className="profile-tabs segmented" role="group" aria-label="Область профиля">
      <button type="button" className={!server ? 'active' : ''} aria-pressed={!server} onClick={() => select('')}>Мой профиль</button>
      <button type="button" className={server ? 'active' : ''} aria-pressed={!!server} disabled={!choices.size}
        onClick={() => select(last || preferred)}>Профили серверов</button>
    </div>}
    {server && <div className="field profile-scope">
      <select aria-label="Профиль сервера" value={server} onChange={e => select(e.target.value)}>
        {[...choices].map(([key, name]) => <option key={key} value={key}>{name}{settings.serverProfiles?.[key] ? ' · свой профиль' : ''}</option>)}
      </select>
      <p className="help-text">Изменения увидят только здесь. Остальные поля обновляются вместе с основным профилем.</p>
    </div>}
    <ProfileEditor {...props} key={server} scope={server}/>
  </div>;
}

function ProfileEditor({ settings, scope, onChange, onSaved }: EditorProps & { scope: string }) {
  const initial = fieldsFor(settings, scope);
  const [name, setName] = useState(initial.displayName);
  const [color, setColor] = useState(initial.avatarColor);
  const [about, setAbout] = useState(initial.about);
  const [customStatus, setCustomStatus] = useState(initial.customStatus);
  const [status, setStatus] = useState(initial.profileStatus);
  const [avatar, setAvatar] = useState(initial.avatar);
  const [animatedAvatar, setAnimatedAvatar] = useState(initial.animatedAvatar);
  const [banner, setBanner] = useState(initial.banner);
  const [bannerType, setBannerType] = useState(initial.bannerType || 'image/webp');
  const [cropFile, setCropFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const shared = fieldsFor(settings);
  const useDefault = (field: keyof ProfileFields, changed: boolean, undo: () => void) =>
    scope && changed ? <button type="button" className="link-btn inherit-field" data-reset-field={field}
      disabled={busy} onClick={() => { undo(); setSaved(false); }}>Как в основном</button> : null;

  const chooseAvatar = async (file?: File) => {
    if (!file) return;
    setError(''); setSaved(false);
    if (file.type !== 'image/gif' && !/\.gif$/i.test(file.name)) {
      setCropFile(file);
      return;
    }
    setBusy(true);
    try {
      const next = await prepareAvatar(file);
      setAvatar(next.avatar);
      setAnimatedAvatar(next.animatedAvatar);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обработать изображение.');
    } finally { setBusy(false); }
  };
  const chooseBanner = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError(''); setSaved(false);
    try {
      const next = await prepareBanner(file);
      setBanner(next.base64);
      setBannerType(next.type);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обработать баннер.');
    } finally { setBusy(false); }
  };
  const save = async () => {
    if (!name.trim() || busy) return;
    const fields: ProfileFields = { displayName: name.trim(), avatarColor: color, profileStatus: status,
      about: about.trim(), customStatus: customStatus.trim(), avatar, animatedAvatar, banner, bannerType };
    setBusy(true);
    const ok = await onChange(scope ? serverPatch(settings, scope, fields) : globalPatch(fields));
    setBusy(false);
    setSaved(ok);
    if (!ok) return setError('Не удалось сохранить профиль. Проверьте место на диске.');
    setError('');
    onSaved?.();
  };
  const reset = async () => {
    if (!await onChange(serverPatch(settings, scope))) return setError('Не удалось сохранить изменения.');
    setName(shared.displayName); setAbout(shared.about); setCustomStatus(shared.customStatus);
    setAvatar(shared.avatar); setAnimatedAvatar(shared.animatedAvatar); setColor(shared.avatarColor);
    setBanner(shared.banner); setBannerType(shared.bannerType || 'image/webp'); setStatus(shared.profileStatus);
    setSaved(true);
    setError('');
  };

  const previewAvatarSrc = avatar ? encodedDataUrl(avatar) : null;
  const previewBannerSrc = banner !== undefined ? (banner ? encodedDataUrl(banner, bannerType) : null) : undefined;

  return <>
    <div className="profile-editor-preview">
      <ProfileBanner customSrc={previewBannerSrc} avatarSrc={previewAvatarSrc} session={null} color={color}/>
      <div className="profile-editor-avatar">
        <Avatar person={{ identity: settings.identity, name, avatarColor: color, status }}
          customSrc={previewAvatarSrc} session={null} className="profile-avatar" showStatus/>
      </div>
      <div className="profile-editor-name"><strong>{name || 'Ваше имя'}</strong><span>{customStatus || statuses.find(item => item.value === status)?.label}</span></div>
    </div>

    <div className="field"><span>Отображаемое имя{useDefault('displayName', name !== shared.displayName, () => setName(shared.displayName))}</span>
      <input type="text" value={name} maxLength={32} onChange={event => { setName(event.target.value); setSaved(false); }}/>
    </div>
    <div className="field"><span>Цвет аватара{useDefault('avatarColor', color !== shared.avatarColor, () => setColor(shared.avatarColor))}</span><div className="color-swatches">{AVATAR_PALETTE.map(hex =>
      <button key={hex} type="button" className={`color-swatch ${color === hex ? 'active' : ''}`}
        style={{ backgroundColor: hex }} onClick={() => { setColor(hex); setSaved(false); }} title={hex}/>)}</div>
    </div>

    <div className="profile-upload-row">
      <div><strong>Аватар</strong>{useDefault('avatar', avatar !== shared.avatar || animatedAvatar !== shared.animatedAvatar,
        () => { setAvatar(shared.avatar); setAnimatedAvatar(shared.animatedAvatar); })}<p className="help-text">PNG, JPEG, WebP с кадрированием до 256 × 256 или GIF до 512 КБ. GIF оживает, когда вы говорите.</p></div>
      <label className="btn-ghost file-button"><Camera size={15}/>Выбрать<input type="file" data-kind="avatar" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy}
        onChange={event => { void chooseAvatar(event.target.files?.[0]); event.target.value = ''; }}/></label>
      {avatar && <button type="button" className="icon-btn" title="Удалить аватар" disabled={busy}
        onClick={() => { setAvatar(''); setAnimatedAvatar(''); setSaved(false); }}><Trash2 size={16}/></button>}
    </div>
    <div className="profile-upload-row">
      <div><strong>Баннер профиля</strong>{useDefault('banner', banner !== shared.banner,
        () => { setBanner(shared.banner); setBannerType(shared.bannerType || 'image/webp'); })}<p className="help-text">PNG, JPEG, WebP (4:1) или анимированный GIF до 1 МБ.</p></div>
      <label className="btn-ghost file-button"><Camera size={15}/>Выбрать<input type="file" data-kind="banner" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy}
        onChange={event => { void chooseBanner(event.target.files?.[0]); event.target.value = ''; }}/></label>
      {banner && <button type="button" className="icon-btn" title="Удалить баннер" disabled={busy}
        onClick={() => { setBanner(''); setSaved(false); }}><Trash2 size={16}/></button>}
    </div>

    <div className="field"><span>Статус в сети{useDefault('profileStatus', status !== shared.profileStatus, () => setStatus(shared.profileStatus))}</span><div className="status-picker">{statuses.map(item =>
      <button key={item.value} type="button" className={status === item.value ? 'active' : ''} onClick={() => { setStatus(item.value); setSaved(false); }}>
        <span className={`presence-dot ${item.value}`}/>{item.label}</button>)}</div>
      {status === 'invisible' && <p className="help-text">Вас не видно в списках. Люди в одной голосовой комнате по-прежнему видят вас.</p>}
    </div>
    <div className="field"><span>Пользовательский статус{useDefault('customStatus', customStatus !== shared.customStatus, () => setCustomStatus(shared.customStatus))}</span>
      <input type="text" value={customStatus} maxLength={64} placeholder="Чем занимаетесь?" onChange={event => { setCustomStatus(event.target.value); setSaved(false); }}/>
    </div>
    <div className="field"><span>Обо мне{useDefault('about', about !== shared.about, () => setAbout(shared.about))} <small>{about.length}/190</small></span>
      <textarea value={about} maxLength={190} rows={4} placeholder="Пара слов о себе" onChange={event => { setAbout(event.target.value); setSaved(false); }}/>
    </div>
    {scope && settings.serverProfiles?.[scope] && <button type="button" className="btn-ghost profile-reset" disabled={busy}
      onClick={reset}>Сбросить до основного профиля</button>}
    {error && <div className="error-box">{error}</div>}
    <div className="settings-save-row"><span className="hint-ok">{saved ? 'Профиль сохранён' : ''}</span>
      <button type="button" className="btn-primary" data-save-profile disabled={busy || !name.trim()} onClick={() => void save()}>{busy ? 'Сохранение…' : 'Сохранить профиль'}</button>
    </div>
    {cropFile && <Suspense fallback={null}><ImageCropDialog file={cropFile} onCancel={() => setCropFile(undefined)} onDone={next => {
      setAvatar(next);
      setAnimatedAvatar('');
      setCropFile(undefined);
      setSaved(false);
    }}/></Suspense>}
  </>;
}
