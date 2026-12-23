import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Send, X } from 'lucide-react';
import type { Badge, ParticipantPresence, RoomChatMessage, ServerSession } from '../types';
import { encodedDataUrl, prepareChatImage } from '../imageAssets';
import { post, ServerError } from '../network/endpoints';
import { badgeColor, roleColorStyle } from './Roles';
import { Avatar } from './Avatar';

interface RoomChatProps {
  roomId: string;
  roomName: string;
  session: ServerSession;
  messages: RoomChatMessage[];
  users: ParticipantPresence[];
  badges: Badge[];
  ownerStyle: Badge;
  onClose: () => void;
}

const URL_PATTERN = /(https?:\/\/[^\s<>()]+)/gi;

function openUrl(raw: string) {
  if (window.vcAPI?.openExternal) {
    void window.vcAPI.openExternal(raw);
  }
}

function renderMessageText(text: string) {
  const parts = text.split(URL_PATTERN);
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      const cleaned = part.replace(/[.,!?;:]+$/, '');
      const tail = part.slice(cleaned.length);
      return (
        <React.Fragment key={idx}>
          <a
            href={cleaned}
            className="room-chat-link"
            onClick={(e) => {
              e.preventDefault();
              openUrl(cleaned);
            }}
          >
            {cleaned}
          </a>
          {tail}
        </React.Fragment>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function formatTime(ts: number) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const RoomChat: React.FC<RoomChatProps> = ({
  roomId,
  roomName,
  session,
  messages,
  users,
  badges,
  ownerStyle,
  onClose,
}) => {
  const [text, setText] = useState('');
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, roomId]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  const attachFile = async (file: File) => {
    setError(null);
    try {
      const encoded = await prepareChatImage(file);
      setPendingImage(encoded);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обработать изображение.');
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void attachFile(file);
          return;
        }
      }
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = text.trim();
    if ((!trimmed && !pendingImage) || sending || !session.ticket) return;
    setSending(true);
    setError(null);
    try {
      await post(session.baseUrl, '/api/room-chat', {
        ticket: session.ticket,
        roomId,
        text: trimmed,
        ...(pendingImage ? { image: pendingImage } : {}),
      });
      setText('');
      setPendingImage(null);
    } catch (err) {
      setError(err instanceof ServerError ? err.message : 'Не удалось отправить сообщение.');
    } finally {
      setSending(false);
    }
  };

  return (
    <aside className="room-chat" aria-label={`Чат комнаты ${roomName}`}>
      <div className="room-chat-header">
        <div className="room-chat-title">
          <strong>Чат · {roomName}</strong>
          <small>Временный · очищается при перезапуске</small>
        </div>
        <button type="button" className="icon-btn" aria-label="Закрыть чат" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <div className="room-chat-list" ref={listRef}>
        {messages.length === 0 ? (
          <div className="room-chat-empty">
            <p>Здесь можно быстро скинуть ссылку или скриншот по Ctrl+V во время разговора.</p>
          </div>
        ) : (
          messages.map((m) => {
            const person = users.find((u) => u.identity === m.identity) || {
              identity: m.identity,
              name: m.name,
              roomId: null,
              muted: false,
              deafened: false,
              streaming: false,
              speaking: false,
            };
            const roleColor = badgeColor(person, badges, ownerStyle);
            return (
              <div key={m.id} className="room-chat-msg">
                <Avatar person={person} session={session} className="mini-avatar" />
                <div className="room-chat-body">
                  <div className="room-chat-meta">
                    <strong style={roleColorStyle(roleColor)}>{m.name}</strong>
                    <time>{formatTime(m.time)}</time>
                  </div>
                  {m.text && <p className="room-chat-text">{renderMessageText(m.text)}</p>}
                  {m.image && (
                    <button
                      type="button"
                      className="room-chat-img-btn"
                      onClick={() => setLightbox(encodedDataUrl(m.image!))}
                      aria-label="Открыть изображение"
                    >
                      <img src={encodedDataUrl(m.image)} alt="" loading="lazy" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {error && <div className="room-chat-error">{error}</div>}

      {pendingImage && (
        <div className="room-chat-preview">
          <img src={encodedDataUrl(pendingImage)} alt="" />
          <button
            type="button"
            className="icon-btn"
            aria-label="Убрать изображение"
            onClick={() => setPendingImage(null)}
          >
            <X size={14} />
          </button>
        </div>
      )}

      <form className="room-chat-form" onSubmit={(e) => void handleSend(e)}>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void attachFile(file);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="icon-btn"
          aria-label="Прикрепить изображение"
          data-tip="Изображение (или Ctrl+V)"
          data-tip-align="start"
          onClick={() => fileRef.current?.click()}
        >
          <ImagePlus size={17} />
        </button>
        <textarea
          rows={1}
          maxLength={800}
          value={text}
          placeholder="Сообщение или Ctrl+V…"
          onPaste={handlePaste}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
        <button
          type="submit"
          className="icon-btn room-chat-send"
          disabled={sending || (!text.trim() && !pendingImage)}
          aria-label="Отправить"
        >
          <Send size={16} />
        </button>
      </form>

      {lightbox && (
        <div className="room-chat-lightbox" onClick={() => setLightbox(null)}>
          <button
            type="button"
            className="icon-btn"
            aria-label="Закрыть"
            onClick={() => setLightbox(null)}
          >
            <X size={20} />
          </button>
          <img src={lightbox} alt="" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </aside>
  );
};
