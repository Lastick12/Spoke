import React, { useEffect, useState } from 'react';
import { pickAvatarColorForIdentity } from '../settings';
import type { ParticipantPresence, ServerSession } from '../types';

const cache = new Map<string, Promise<string>>();
const avgColorCache = new Map<string, Promise<string>>();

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

function computeAverageColor(src: string): Promise<string> {
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 16;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve('');
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        let r = 0, g = 0, b = 0, weightSum = 0;
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 128) continue;
          const pr = data[i], pg = data[i + 1], pb = data[i + 2];
          const max = Math.max(pr, pg, pb);
          const min = Math.min(pr, pg, pb);
          const sat = max === 0 ? 0 : (max - min) / max;
          const w = 1 + sat * 1.5;
          r += pr * w;
          g += pg * w;
          b += pb * w;
          weightSum += w;
        }
        if (!weightSum) return resolve('');
        resolve(`rgb(${Math.round(r / weightSum)}, ${Math.round(g / weightSum)}, ${Math.round(b / weightSum)})`);
      } catch {
        resolve('');
      }
    };
    img.onerror = () => resolve('');
    img.src = src;
  });
}

export function useAverageColor(src: string | null): string | null {
  const [avg, setAvg] = useState<string | null>(null);
  useEffect(() => {
    setAvg(null);
    if (!src) return;
    let active = true;
    let pending = avgColorCache.get(src);
    if (!pending) {
      pending = computeAverageColor(src);
      avgColorCache.set(src, pending);
      if (avgColorCache.size > 200) {
        const first = avgColorCache.keys().next().value;
        if (first) avgColorCache.delete(first);
      }
    }
    void pending.then(value => { if (active) setAvg(value || null); });
    return () => { active = false; };
  }, [src]);
  return avg;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.trim().slice(0, 2) || '?').toUpperCase();
}

export function Avatar({ person, session, className = 'mini-avatar', speaking = false, color, showStatus = false, customSrc }: {
  person: Pick<ParticipantPresence, 'identity' | 'name' | 'avatarColor' | 'avatar' | 'animatedAvatar' | 'status'>;
  session: ServerSession | null;
  className?: string;
  speaking?: boolean;
  color?: string;
  showStatus?: boolean;
  customSrc?: string | null;
}) {
  const staticUrl = useAsset(session, person.avatar, !customSrc);
  const animatedUrl = useAsset(session, person.animatedAvatar, speaking && !customSrc);
  const src = customSrc || (speaking && animatedUrl ? animatedUrl : staticUrl);
  const status = person.status || 'online';
  const baseColor = color || person.avatarColor || pickAvatarColorForIdentity(person.identity);
  return <div className={`${className} ${speaking ? 'speaking' : ''} ${src ? 'has-image' : ''}`}
    style={{ backgroundColor: src ? 'transparent' : baseColor, '--avatar': baseColor } as React.CSSProperties}>
    {!src && initials(person.name)}
    {src && <img key={`${src}-${speaking}`} src={src} alt="" draggable={false}/>}
    {showStatus && <span className={`presence-dot ${status}`} title={{ online: 'В сети', away: 'Отошёл', dnd: 'Не беспокоить', invisible: 'Невидимый' }[status]}/>}
  </div>;
}

export function ProfileBanner({ token, session, color, avatarToken, avatarSrc, customSrc }: {
  token?: string;
  session: ServerSession | null;
  color?: string;
  avatarToken?: string;
  avatarSrc?: string | null;
  customSrc?: string | null;
}) {
  const remoteBanner = useAsset(session, token, customSrc === undefined);
  const bannerUrl = customSrc !== undefined ? customSrc : remoteBanner;
  const remoteAvatar = useAsset(session, avatarToken, !bannerUrl && !avatarSrc);
  const avgColor = useAverageColor(!bannerUrl ? (avatarSrc || remoteAvatar) : null);
  const fallback = avgColor || color || 'var(--accent)';
  const style: React.CSSProperties = bannerUrl
    ? { backgroundColor: 'var(--bg-2)' }
    : avgColor
      ? { background: `linear-gradient(135deg, ${avgColor}, color-mix(in srgb, ${avgColor} 62%, #0c0e13))` }
      : { backgroundColor: fallback };
  return <div className="profile-banner" style={style}>
    {bannerUrl && <img src={bannerUrl} alt="" draggable={false}/>}
  </div>;
}

export function AssetImage({ token, session, className, fallback }: {
  token?: string; session: ServerSession | null; className?: string; fallback: React.ReactNode;
}) {
  const url = useAsset(session, token);
  return url ? <img className={className} src={url} alt="" draggable={false}/> : <>{fallback}</>;
}
