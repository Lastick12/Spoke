import React, { useEffect, useState } from 'react';
import type { ParticipantPresence, ServerSession } from '../types';

const cache = new Map<string, Promise<string>>();

export function useAsset(session: ServerSession | null, token?: string, enabled = true): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const baseUrl = session?.baseUrl;
  const password = session?.password;
  useEffect(() => {
    setUrl(null);
    if (!baseUrl || !password || !token || !enabled) return;
    let active = true;
    const key = baseUrl + '/' + token;
    let pending = cache.get(key);
    if (!pending) {
      pending = fetch(`${baseUrl}/api/asset/${token}`, {
        headers: { 'X-VC-Password': password }, redirect: 'error', cache: 'force-cache',
      }).then(async response => {
        if (!response.ok) throw new Error('Asset unavailable');
        return URL.createObjectURL(await response.blob());
      });
      cache.set(key, pending);
      pending.catch(() => cache.delete(key));
    }
    void pending.then(value => { if (active) setUrl(value); }).catch(() => { if (active) setUrl(null); });
    return () => { active = false; };
  }, [baseUrl, password, token, enabled]);
  return url;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.trim().slice(0, 2) || '?').toUpperCase();
}

export function Avatar({ person, session, className = 'mini-avatar', speaking = false, color, showStatus = false }: {
  person: Pick<ParticipantPresence, 'identity' | 'name' | 'avatarColor' | 'avatar' | 'animatedAvatar' | 'status'>;
  session: ServerSession | null;
  className?: string;
  speaking?: boolean;
  color?: string;
  showStatus?: boolean;
}) {
  const staticUrl = useAsset(session, person.avatar);
  const animatedUrl = useAsset(session, person.animatedAvatar, speaking);
  const src = speaking && animatedUrl ? animatedUrl : staticUrl;
  const status = person.status || 'online';
  return <div className={`${className} ${speaking ? 'speaking' : ''}`}
    style={{ backgroundColor: color || person.avatarColor || '#566480', '--avatar': color || person.avatarColor || '#566480' } as React.CSSProperties}>
    {!src && initials(person.name)}
    {src && <img key={`${src}-${speaking}`} src={src} alt="" draggable={false}/>}
    {showStatus && <span className={`presence-dot ${status}`} title={{ online: 'В сети', away: 'Отошёл', dnd: 'Не беспокоить', invisible: 'Невидимый' }[status]}/>}
  </div>;
}

export function ProfileBanner({ token, session, color }: { token?: string; session: ServerSession | null; color?: string }) {
  const url = useAsset(session, token);
  return <div className="profile-banner" style={{ backgroundColor: color || 'var(--accent)' }}>
    {url && <img src={url} alt="" draggable={false}/>}
  </div>;
}

export function AssetImage({ token, session, className, fallback }: {
  token?: string; session: ServerSession | null; className?: string; fallback: React.ReactNode;
}) {
  const url = useAsset(session, token);
  return url ? <img className={className} src={url} alt="" draggable={false}/> : <>{fallback}</>;
}
