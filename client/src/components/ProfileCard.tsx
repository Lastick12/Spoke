import React, { useEffect, useState } from 'react';
import {
  ArrowLeft, Camera, Check, ChevronRight, Copy, Pencil, Plus, Trash2, Tv, Volume2, VolumeX, X,
} from 'lucide-react';
import type {
  Badge, ParticipantPresence, PresenceStatus, RoomInfo, ServerSession, UserSettings,
} from '../types';
import { post, ServerError } from '../network/endpoints';
import { encodedDataUrl, prepareAvatar, prepareBanner } from '../imageAssets';
import { AVATAR_PALETTE } from '../settings';
import { AssetImage, Avatar, ProfileBanner } from './Avatar';
import { Dialog } from './Dialog';
import { Actions, canModerate } from './Management';
import { badgeColor, roleColorStyle } from './Roles';

const STATUS_OPTIONS: { value: PresenceStatus; label: string; hint?: string }[] = [
  { value: 'online', label: 'В сети' },
  { value: 'away', label: 'Отошёл' },
  { value: 'dnd', label: 'Не беспокоить' },
  { value: 'invisible', label: 'Невидимый', hint: 'Скрывает в списках, но видно в голосовой комнате' },
];

export interface ProfileCardProps {
  mode: 'modal' | 'popover';
  person: ParticipantPresence;
  isSelf: boolean;
  speaking: boolean;
  avatarColor: string;
  session: ServerSession;
  settings: UserSettings;
  ownerStyle: Badge;
  badges: Badge[];
  rooms: RoomInfo[];
  rank: number;
  can: (right: string) => boolean;
  hasStream?: boolean;
  isWatching?: boolean;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onUserVolume: (identity: string, vol: number | 'toggle') => void;
  onStreamVolume: (identity: string, vol: number) => void;
  onToggleWatch?: () => void;
  onCommand: (cmd: Record<string, unknown>) => Promise<unknown>;
  onModAction: (cmd: Record<string, unknown>, target: ParticipantPresence) => void;
}

export function ProfileCard({
  mode, person, isSelf, speaking, avatarColor, session, settings, ownerStyle, badges, rooms,
  rank, can, hasStream, isWatching, onClose, onUpdateSettings, onUserVolume, onStreamVolume,
  onToggleWatch, onCommand, onModAction,
}: ProfileCardProps) {
  const [editing, setEditing] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [statusEditorOpen, setStatusEditorOpen] = useState(false);
  const [rolePickerOpen, setRolePickerOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [quickStatus, setQuickStatus] = useState(person.customStatus || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Inline full-editor draft state (for self)
  const [draftName, setDraftName] = useState(settings.displayName);
  const [draftAbout, setDraftAbout] = useState(person.about || '');
  const [draftCustomStatus, setDraftCustomStatus] = useState(person.customStatus || '');
  const [draftColor, setDraftColor] = useState(settings.avatarColor);
  const [draftAvatar, setDraftAvatar] = useState<string | undefined>(undefined);
  const [draftAnimatedAvatar, setDraftAnimatedAvatar] = useState<string | undefined>(undefined);
  const [draftBanner, setDraftBanner] = useState<string | undefined>(undefined);
  const [draftBannerType, setDraftBannerType] = useState<'image/webp' | 'image/gif'>('image/webp');

  const currentStatus: PresenceStatus = person.status || (isSelf ? settings.profileStatus : 'online') || 'online';
  const currentStatusLabel = STATUS_OPTIONS.find(s => s.value === currentStatus)?.label || 'В сети';

  useEffect(() => {
    setQuickStatus(person.customStatus || '');
  }, [person.customStatus, person.identity]);

  useEffect(() => {
    if (mode !== 'popover') return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, onClose]);

  const enterEdit = () => {
    setDraftName(settings.displayName);
    setDraftAbout(person.about || '');
    setDraftCustomStatus(person.customStatus || '');
    setDraftColor(settings.avatarColor);
    setDraftAvatar(undefined);
    setDraftAnimatedAvatar(undefined);
    setDraftBanner(undefined);
    setDraftBannerType('image/webp');
    setError('');
    setStatusMenuOpen(false);
    setStatusEditorOpen(false);
    setEditing(true);
  };

  const applyPresenceStatus = async (next: PresenceStatus) => {
    if (!session.ticket || busy) return;
    setBusy(true); setError('');
    try {
      await post(session.baseUrl, '/api/profile', { ticket: session.ticket, status: next });
      onUpdateSettings({ profileStatus: next });
      setStatusMenuOpen(false);
    } catch (err) {
      setError(err instanceof ServerError ? err.message : 'Не удалось изменить статус.');
    } finally { setBusy(false); }
  };

  const saveQuickStatus = async (nextText: string) => {
    if (!session.ticket || busy) return;
    setBusy(true); setError('');
    try {
      await post(session.baseUrl, '/api/profile', { ticket: session.ticket, customStatus: nextText.trim() });
      setStatusEditorOpen(false);
    } catch (err) {
      setError(err instanceof ServerError ? err.message : 'Не удалось обновить статус.');
    } finally { setBusy(false); }
  };

  const chooseAvatar = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const next = await prepareAvatar(file);
      setDraftAvatar(next.avatar);
      setDraftAnimatedAvatar(next.animatedAvatar);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обработать аватар.');
    } finally { setBusy(false); }
  };

  const chooseBanner = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const next = await prepareBanner(file);
      setDraftBanner(next.base64);
      setDraftBannerType(next.type);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обработать баннер.');
    } finally { setBusy(false); }
  };

  const saveInlineProfile = async () => {
    if (!draftName.trim() || !session.ticket || busy) return;
    setBusy(true); setError('');
    try {
      await post(session.baseUrl, '/api/profile', {
        ticket: session.ticket,
        about: draftAbout,
        customStatus: draftCustomStatus,
        avatarColor: draftColor,
        ...(draftAvatar !== undefined ? { avatar: draftAvatar } : {}),
        ...(draftAnimatedAvatar !== undefined ? { animatedAvatar: draftAnimatedAvatar } : {}),
        ...(draftBanner !== undefined ? { banner: draftBanner } : {}),
      });
      onUpdateSettings({ displayName: draftName.trim(), avatarColor: draftColor });
      setEditing(false);
    } catch (err) {
      setError(err instanceof ServerError ? err.message : 'Не удалось сохранить профиль.');
    } finally { setBusy(false); }
  };

  const copyDeviceId = () => {
    void navigator.clipboard.writeText(person.identity.slice(0, 8)).then(() => {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1600);
    }).catch(() => {});
  };

  const assignableRoles = badges.filter((b, i) => can('roles') && rank < i && b.id !== 'all' && canModerate(session, person, rank));
  const shownRoles = [ownerStyle, ...badges].filter(b => b.id === 'owner' ? person.role === 'owner' : person.badges?.includes(b.id));
  const vol = settings.userVolumes[person.identity] ?? 100;
  const streamVol = settings.streamVolumes[person.identity] ?? 100;

  const previewAvatarSrc = editing && draftAvatar ? encodedDataUrl(draftAvatar) : null;
  const previewBannerSrc = editing && draftBanner !== undefined
    ? (draftBanner ? encodedDataUrl(draftBanner, draftBannerType) : null)
    : undefined;
  const activeColor = editing ? draftColor : avatarColor;

  const card = (
    <section
      className={`modal person-card ${mode === 'popover' ? 'self-popover-card' : ''} ${editing ? 'is-editing' : ''}`}
      onClick={e => e.stopPropagation()}
    >
      <div className="person-banner-wrap">
        <ProfileBanner
          token={person.banner}
          customSrc={previewBannerSrc}
          avatarToken={editing && draftAvatar === '' ? undefined : person.avatar}
          avatarSrc={previewAvatarSrc}
          session={session}
          color={activeColor}
        />
        {editing && (
          <div className="banner-edit-controls">
            <label className="icon-btn banner-edit-btn" title="Изменить баннер (PNG, JPEG, WebP, GIF)">
              <Camera size={15}/>
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy}
                onChange={e => { void chooseBanner(e.target.files?.[0]); e.target.value = ''; }}/>
            </label>
            {(person.banner || draftBanner) && (
              <button type="button" className="icon-btn banner-edit-btn" title="Удалить баннер" disabled={busy}
                onClick={() => setDraftBanner('')}>
                <Trash2 size={15}/>
              </button>
            )}
          </div>
        )}
        <button className="icon-btn person-close" title="Закрыть" onClick={onClose}><X size={18}/></button>
      </div>

      <div className="person-profile-head">
        <div className="person-avatar-slot">
          <Avatar
            person={{
              ...person,
              name: editing ? draftName : person.name,
              avatarColor: activeColor,
              avatar: editing && draftAvatar === '' ? undefined : person.avatar,
              status: currentStatus,
            }}
            customSrc={previewAvatarSrc}
            session={session}
            className="profile-avatar"
            color={activeColor}
            speaking={speaking}
            showStatus
          />
          {editing && (
            <label className="avatar-edit-overlay" title="Сменить аватар (PNG, JPEG, WebP, GIF)">
              <Camera size={20}/>
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy}
                onChange={e => { void chooseAvatar(e.target.files?.[0]); e.target.value = ''; }}/>
            </label>
          )}
        </div>

        {!editing && (
          isSelf ? (
            <button
              type="button"
              className={`status-bubble ${person.customStatus ? 'has-text' : ''}`}
              onClick={() => { setStatusEditorOpen(v => !v); setStatusMenuOpen(false); }}
              title="Изменить пользовательский статус"
            >
              {!person.customStatus && <Plus size={13}/>}
              <span>{person.customStatus || 'Добавить статус'}</span>
            </button>
          ) : person.customStatus ? (
            <div className="status-bubble has-text readonly"><span>{person.customStatus}</span></div>
          ) : null
        )}
      </div>

      <div className="person-content">
        {editing ? (
          <form className="inline-profile-form" onSubmit={e => { e.preventDefault(); void saveInlineProfile(); }}>
            <div className="inline-edit-bar">
              <button type="button" className="btn-ghost btn-xs" onClick={() => setEditing(false)}>
                <ArrowLeft size={14}/> Назад
              </button>
              {(person.avatar || draftAvatar) && (
                <button type="button" className="btn-ghost btn-xs" disabled={busy}
                  onClick={() => { setDraftAvatar(''); setDraftAnimatedAvatar(''); }}>
                  <Trash2 size={13}/> Убрать аватар
                </button>
              )}
            </div>
            <label className="field"><span>Имя</span>
              <input type="text" value={draftName} maxLength={32} onChange={e => setDraftName(e.target.value)}/>
            </label>
            <label className="field"><span>Статус</span>
              <input type="text" value={draftCustomStatus} maxLength={64} placeholder="Чем занимаетесь?" onChange={e => setDraftCustomStatus(e.target.value)}/>
            </label>
            <label className="field"><span>Обо мне <small>{draftAbout.length}/190</small></span>
              <textarea value={draftAbout} maxLength={190} rows={3} placeholder="Пара слов о себе" onChange={e => setDraftAbout(e.target.value)}/>
            </label>
            <div className="field"><span>Цвет</span>
              <div className="color-swatches">{AVATAR_PALETTE.map(hex => (
                <button key={hex} type="button" className={`color-swatch ${draftColor === hex ? 'active' : ''}`}
                  style={{ backgroundColor: hex }} onClick={() => setDraftColor(hex)} title={hex}/>
              ))}</div>
            </div>
            {error && <div className="error-box">{error}</div>}
            <div className="inline-edit-actions">
              <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>Отмена</button>
              <button type="submit" className="btn-primary" disabled={busy || !draftName.trim() || !session.ticket}>
                {busy ? 'Сохранение…' : 'Сохранить'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="person-identity-block">
              <h2 id="dialog-title" style={roleColorStyle(badgeColor(person, badges, ownerStyle))}>{person.name}</h2>
              <span className="person-presence">
                {rooms.find(r => r.id === person.roomId)?.name || currentStatusLabel}
                {person.deafened ? ' · Звук выключен' : person.muted ? ' · Микрофон выключен' : ''}
                {person.streaming ? ' · В эфире' : ''}
              </span>
            </div>

            {isSelf && statusEditorOpen && (
              <form className="quick-status-form" onSubmit={e => { e.preventDefault(); void saveQuickStatus(quickStatus); }}>
                <input
                  autoFocus
                  type="text"
                  value={quickStatus}
                  maxLength={64}
                  placeholder="Чем занимаетесь?"
                  onChange={e => setQuickStatus(e.target.value)}
                />
                <button type="submit" className="btn-primary btn-xs" disabled={busy}>Сохранить</button>
                {person.customStatus && (
                  <button type="button" className="icon-btn" title="Очистить статус" disabled={busy}
                    onClick={() => void saveQuickStatus('')}>
                    <Trash2 size={14}/>
                  </button>
                )}
              </form>
            )}

            {isSelf && (
              <button type="button" className="btn-primary profile-edit-cta" onClick={enterEdit}>
                <Pencil size={15}/> Редактировать профиль
              </button>
            )}

            {(shownRoles.length > 0 || assignableRoles.length > 0) && (
              <div className="profile-chips">
                {shownRoles.map(b => (
                  <span key={b.id} style={roleColorStyle(b.color)}>
                    <AssetImage session={session} token={b.icon} className="badge-icon" fallback={null}/>
                    {b.name}
                  </span>
                ))}
                {!isSelf && assignableRoles.length > 0 && (
                  <button type="button" className="role-add-chip" title="Назначить или снять роли"
                    onClick={() => setRolePickerOpen(v => !v)}>
                    <Plus size={13}/> Роли
                  </button>
                )}
              </div>
            )}

            {!isSelf && rolePickerOpen && assignableRoles.length > 0 && (
              <div className="card-role-picker">
                {assignableRoles.map(b => (
                  <label key={b.id} style={roleColorStyle(b.color)}>
                    <input
                      type="checkbox"
                      checked={person.badges?.includes(b.id) || false}
                      onChange={e => void onCommand({ action: 'assign', identity: person.identity, badge: b.id, enabled: e.target.checked })}
                    />
                    <AssetImage session={session} token={b.icon} className="badge-icon" fallback={null}/>
                    {b.name}
                  </label>
                ))}
              </div>
            )}

            {person.about && (
              <div className="person-about">
                <strong>Обо мне</strong>
                <p>{person.about}</p>
              </div>
            )}

            {isSelf && (
              <div className="profile-action-box">
                <button
                  type="button"
                  className="profile-action-row"
                  onClick={() => { setStatusMenuOpen(v => !v); setStatusEditorOpen(false); }}
                >
                  <span className={`presence-dot ${currentStatus}`}/>
                  <span className="profile-action-label">{currentStatusLabel}</span>
                  <ChevronRight size={15} className={statusMenuOpen ? 'rotated' : ''}/>
                </button>
                {statusMenuOpen && (
                  <div className="profile-status-list">
                    {STATUS_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={busy}
                        className={`profile-status-opt ${currentStatus === opt.value ? 'active' : ''}`}
                        onClick={() => void applyPresenceStatus(opt.value)}
                      >
                        <span className={`presence-dot ${opt.value}`}/>
                        <span className="profile-status-opt-text">
                          <strong>{opt.label}</strong>
                          {opt.hint && <small>{opt.hint}</small>}
                        </span>
                        {currentStatus === opt.value && <Check size={14}/>}
                      </button>
                    ))}
                  </div>
                )}
                <button type="button" className="profile-action-row" onClick={copyDeviceId}>
                  {copiedId ? <Check size={15}/> : <Copy size={15}/>}
                  <span className="profile-action-label">{copiedId ? 'Код устройства скопирован' : `Код устройства · ${person.identity.slice(0, 8)}`}</span>
                </button>
              </div>
            )}

            {!isSelf && (
              <div className="profile-action-box">
                <div className="profile-vol-block">
                  <div className="field-row">
                    <span>Громкость голоса</span>
                    <span className="vol-label">{vol}%</span>
                  </div>
                  <div className="profile-vol-controls">
                    <button type="button" className="icon-btn" title={vol === 0 ? 'Включить голос' : 'Заглушить для себя'}
                      onClick={() => onUserVolume(person.identity, 'toggle')}>
                      {vol === 0 ? <VolumeX size={16}/> : <Volume2 size={16}/>}
                    </button>
                    <input type="range" min={0} max={200} value={vol}
                      onChange={e => onUserVolume(person.identity, Number(e.target.value))}/>
                  </div>
                </div>

                {!settings.voiceOnly && hasStream && onToggleWatch && (
                  <div className="profile-vol-block">
                    <button type="button" className="profile-action-row" onClick={() => { onToggleWatch(); onClose(); }}>
                      <Tv size={15}/>
                      <span className="profile-action-label">{isWatching ? 'Скрыть показ экрана' : 'Смотреть экран'}</span>
                    </button>
                    <div className="field-row" style={{ marginTop: 6 }}>
                      <span>Громкость экрана</span>
                      <span className="vol-label">{streamVol}%</span>
                    </div>
                    <input type="range" min={0} max={200} value={streamVol}
                      onChange={e => onStreamVolume(person.identity, Number(e.target.value))}/>
                  </div>
                )}

                {canModerate(session, person, rank) && (
                  <div className="profile-mod-block">
                    <Actions can={can} person={person} run={cmd => { onClose(); onModAction(cmd, person); }}/>
                  </div>
                )}

                <button type="button" className="profile-action-row" onClick={copyDeviceId}>
                  {copiedId ? <Check size={15}/> : <Copy size={15}/>}
                  <span className="profile-action-label">{copiedId ? 'Код устройства скопирован' : `Код устройства · ${person.identity.slice(0, 8)}`}</span>
                </button>
              </div>
            )}

            {error && <div className="error-box">{error}</div>}
          </>
        )}
      </div>
    </section>
  );

  if (mode === 'popover') {
    return (
      <div className="profile-popover-backdrop" onClick={onClose}>
        {card}
      </div>
    );
  }
  return <Dialog onClose={onClose}>{card}</Dialog>;
}
