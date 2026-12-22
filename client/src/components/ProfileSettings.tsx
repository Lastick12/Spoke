import React, { useState } from 'react';
import { Camera, Trash2 } from 'lucide-react';
import type { ParticipantPresence, PresenceStatus, ServerSession, UserSettings } from '../types';
import { post, ServerError } from '../network/endpoints';
import { encodedDataUrl, prepareAvatar, prepareBanner } from '../imageAssets';
import { AVATAR_PALETTE } from '../settings';
import { Avatar, ProfileBanner } from './Avatar';

const statuses: { value: PresenceStatus; label: string }[] = [
  { value: 'online', label: 'В сети' },
  { value: 'away', label: 'Отошёл' },
  { value: 'dnd', label: 'Не беспокоить' },
  { value: 'invisible', label: 'Невидимый' },
];

export function ProfileSettings({ settings, profile, session, onChange }: {
  settings: UserSettings;
  profile?: ParticipantPresence;
  session: ServerSession;
  onChange: (patch: Partial<UserSettings>) => void;
}) {
  const [name, setName] = useState(settings.displayName);
  const [about, setAbout] = useState(profile?.about || '');
  const [customStatus, setCustomStatus] = useState(profile?.customStatus || '');
  const [status, setStatus] = useState<PresenceStatus>(profile?.status || settings.profileStatus || 'online');
  const [avatar, setAvatar] = useState<string>();
  const [animatedAvatar, setAnimatedAvatar] = useState<string>();
  const [banner, setBanner] = useState<string>();
  const [bannerType, setBannerType] = useState<'image/webp' | 'image/gif'>('image/webp');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const person: ParticipantPresence = profile || {
    identity: settings.identity, name, roomId: null, muted: false, deafened: false,
    streaming: false, speaking: false, avatarColor: settings.avatarColor, status,
  };

  const chooseAvatar = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError(''); setSaved(false);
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
    setBusy(true); setError(''); setSaved(false);
    try {
      await post(session.baseUrl, '/api/profile', {
        ticket: session.ticket, about, customStatus, status, avatarColor: settings.avatarColor,
        ...(avatar !== undefined ? { avatar } : {}),
        ...(animatedAvatar !== undefined ? { animatedAvatar } : {}),
        ...(banner !== undefined ? { banner } : {}),
      });
      onChange({ displayName: name.trim(), profileStatus: status });
      setSaved(true);
    } catch (err) {
      setError(err instanceof ServerError ? err.message : 'Не удалось сохранить профиль.');
    } finally { setBusy(false); }
  };

  const previewAvatarSrc = avatar ? encodedDataUrl(avatar) : null;
  const previewBannerSrc = banner !== undefined ? (banner ? encodedDataUrl(banner, bannerType) : null) : undefined;

  return <div className="settings-stack profile-settings">
    <div className="profile-editor-preview">
      <ProfileBanner
        token={person.banner}
        customSrc={previewBannerSrc}
        avatarToken={avatar === '' ? undefined : person.avatar}
        avatarSrc={previewAvatarSrc}
        session={session}
        color={settings.avatarColor}
      />
      <div className="profile-editor-avatar">
        <Avatar
          person={{ ...person, name, avatarColor: settings.avatarColor, avatar: avatar === '' ? undefined : person.avatar, status }}
          customSrc={previewAvatarSrc}
          session={session}
          className="profile-avatar"
          showStatus
        />
      </div>
      <div className="profile-editor-name"><strong>{name || 'Ваше имя'}</strong><span>{customStatus || statuses.find(item => item.value === status)?.label}</span></div>
    </div>

    <div className="field"><span>Отображаемое имя</span>
      <input type="text" value={name} maxLength={32} onChange={event => { setName(event.target.value); setSaved(false); }}/>
    </div>
    <div className="field"><span>Цвет аватара</span><div className="color-swatches">{AVATAR_PALETTE.map(hex =>
      <button key={hex} type="button" className={`color-swatch ${settings.avatarColor === hex ? 'active' : ''}`}
        style={{ backgroundColor: hex }} onClick={() => onChange({ avatarColor: hex })} title={hex}/>)}</div>
    </div>

    <div className="profile-upload-row">
      <div><strong>Аватар</strong><p className="help-text">PNG, JPEG, WebP или GIF до 512 КБ. GIF оживает, когда вы говорите.</p></div>
      <label className="btn-ghost file-button"><Camera size={15}/>Выбрать<input type="file" data-kind="avatar" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy}
        onChange={event => { void chooseAvatar(event.target.files?.[0]); event.target.value = ''; }}/></label>
      {(person.avatar || avatar) && <button type="button" className="icon-btn" title="Удалить аватар" disabled={busy}
        onClick={() => { setAvatar(''); setAnimatedAvatar(''); setSaved(false); }}><Trash2 size={16}/></button>}
    </div>
    <div className="profile-upload-row">
      <div><strong>Баннер профиля</strong><p className="help-text">PNG, JPEG, WebP (4:1) или анимированный GIF до 1 МБ.</p></div>
      <label className="btn-ghost file-button"><Camera size={15}/>Выбрать<input type="file" data-kind="banner" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy}
        onChange={event => { void chooseBanner(event.target.files?.[0]); event.target.value = ''; }}/></label>
      {(person.banner || banner) && <button type="button" className="icon-btn" title="Удалить баннер" disabled={busy}
        onClick={() => { setBanner(''); setSaved(false); }}><Trash2 size={16}/></button>}
    </div>

    <div className="field"><span>Статус в сети</span><div className="status-picker">{statuses.map(item =>
      <button key={item.value} type="button" className={status === item.value ? 'active' : ''} onClick={() => { setStatus(item.value); setSaved(false); }}>
        <span className={`presence-dot ${item.value}`}/>{item.label}</button>)}</div>
      {status === 'invisible' && <p className="help-text">Вас не видно в списках. Люди в одной голосовой комнате по-прежнему видят вас.</p>}
    </div>
    <div className="field"><span>Пользовательский статус</span>
      <input type="text" value={customStatus} maxLength={64} placeholder="Чем занимаетесь?" onChange={event => { setCustomStatus(event.target.value); setSaved(false); }}/>
    </div>
    <div className="field"><span>Обо мне <small>{about.length}/190</small></span>
      <textarea value={about} maxLength={190} rows={4} placeholder="Пара слов о себе" onChange={event => { setAbout(event.target.value); setSaved(false); }}/>
    </div>
    {error && <div className="error-box">{error}</div>}
    <div className="settings-save-row"><span className="hint-ok">{saved ? 'Профиль сохранён' : ''}</span>
      <button type="button" className="btn-primary" disabled={busy || !name.trim() || !session.ticket} onClick={() => void save()}>{busy ? 'Сохранение…' : 'Сохранить профиль'}</button>
    </div>
  </div>;
}
