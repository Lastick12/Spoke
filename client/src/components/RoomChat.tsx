import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Copy, ImagePlus, Reply, Send, SmilePlus, Trash2, X } from 'lucide-react';
import type { Badge, ParticipantPresence, RoomChatMessage, ServerSession } from '../types';
import { encodedDataUrl, prepareChatImage, resizeWebP } from '../imageAssets';
import { post, ServerError } from '../network/endpoints';
import { badgeColor, roleColorStyle } from './Roles';
import { Avatar } from './Avatar';

interface RoomChatProps {
  self: string;
  canRemove: (author:string)=>boolean;
  historyError: boolean;
  retryHistory: () => void;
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
  self, canRemove, historyError, retryHistory,
  roomId,
  roomName,
  session,
  messages,
  users,
  badges,
  ownerStyle,
  onClose,
}) => {
  const [reply, setReply] = useState('');
  const [actions, toggleActions] = useState('');
  const [removing, confirmRemove] = useState('');
  const [copied, setCopied] = useState(false);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  const stick = useRef(true);
  const attaching = useRef(0);
  const [text, setText] = useState('');
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{id:string; src:string} | null>(null);
  const [preview, setPreview] = useState('');
  const replying = messages.find(m=>m.id===reply);
  const myName = users.find(p=>p.identity===self)?.name;
  const query = text.match(/(?:^|\s)@([^@\s]*)$/)?.[1];
  const choices = query === undefined ? [] : users.filter(p=>p.identity!==self &&
    p.name.toLowerCase().includes(query.toLowerCase())).slice(0,5);
  const last = messages.at(-1);
  const action = async (op:string, id:string, reaction?:string) => {
    toggleActions('');
    confirmRemove('');
    setError(null);
    try {
      const result = await post(session.baseUrl, '/api/room-chat/'+op, { ticket:session.ticket, roomId, id, reaction });
      if (op === 'image' && result.image) {
        setCopied(false);
        setLightbox({id, src:encodedDataUrl(result.image)});
      }
    } catch (e) { setError(e instanceof ServerError ? e.message : 'Нет связи с комнатой. Повторите попытку.'); }
  };
  const mention = (name:string, complete=false) => {
    setText(((complete ? text.slice(0,text.lastIndexOf('@')) : text + (text && !text.endsWith(' ') ? ' ' : '')) + '@' + name + ' ').slice(0,800));
    editor.current?.focus();
  };
  const copy = async () => {
    const img = photo.current;
    if (!img || !img.naturalWidth) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      canvas.getContext('2d')!.drawImage(img,0,0);
      if (!await window.vcAPI?.copyImage(canvas.toDataURL('image/png'))) throw new Error();
      setCopied(true);
    } catch { setLightbox(null); setError('Не удалось скопировать изображение.'); }
  };
  useEffect(()=>{
    if (lightbox && !messages.some(m=>m.id===lightbox.id && m.hasImage)) setLightbox(null);
    if (reply && !replying) setReply('');
  }, [messages,lightbox,reply,replying]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (stick.current || last?.identity===self) el.scrollTop = el.scrollHeight;
  }, [last?.id, roomId, self]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  const attachFile = async (file: File) => {
    const id = ++attaching.current;
    setError(null);
    setBusy(true);
    try {
      const encoded = await prepareChatImage(file);
      const thumb = await resizeWebP(file,300,300,20*1024,false);
      if (id !== attaching.current) return;
      setPreview(thumb.base64);
      setPendingImage(encoded);
    } catch (err) {
      if (id === attaching.current) setError(err instanceof Error ? err.message : 'Не удалось обработать изображение.');
    } finally { if (id === attaching.current) setBusy(false); }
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
    if ((!trimmed && !pendingImage) || sending || busy || !session.ticket) return;
    setSending(true);
    setError(null);
    try {
      await post(session.baseUrl, '/api/room-chat', {
        ticket: session.ticket,
        roomId,
        text: trimmed,
        replyTo: replying?.id,
        ...(pendingImage ? { image: pendingImage, preview } : {}),
      });
      setReply('');
      setText('');
      setPendingImage(null);
    } catch (err) {
      setError(err instanceof ServerError ? err.message : 'Не удалось отправить сообщение.');
    } finally {
      setSending(false);
    }
  };

  return (
    <aside className={drag ? "room-chat dragging" : "room-chat"}
      onDragOver={e=>{ if(e.dataTransfer.types.includes('Files')){e.preventDefault();setDrag(true);} }}
      onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)}}
      onDrop={e=>{ e.preventDefault(); setDrag(false); const file=e.dataTransfer.files[0]; if(file && !sending) void attachFile(file); }}
      aria-label={`Чат комнаты ${roomName}`}>
      <div className="room-chat-header">
        <div className="room-chat-title">
          <strong>Чат · {roomName}</strong>
          <small>В звонке · последние 50 сообщений</small>
        </div>
        <button type="button" className="icon-btn" aria-label="Закрыть чат" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      {historyError && <button className="room-chat-error" onClick={retryHistory}>Не удалось загрузить историю. Повторить</button>}
      <div className="room-chat-list" ref={listRef} onScroll={e=>{
        const el=e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}>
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
            const parent = m.replyTo && messages.find(other=>other.id===m.replyTo);
            const highlighted = myName && m.text.toLowerCase().includes('@'+myName.toLowerCase());
            const roleColor = badgeColor(person, badges, ownerStyle);
            return (
              <div key={m.id} className={highlighted ? "room-chat-msg mentioned" : "room-chat-msg"}>
                <Avatar person={person} session={session} className="mini-avatar" />
                <div className="room-chat-body">
                  <div className="room-chat-meta">
                    <button className="chat-name" style={roleColorStyle(roleColor)} title="Упомянуть" onClick={()=>mention(m.name)}>{m.name}</button>
                    <time>{formatTime(m.time)}</time>
                    <div className="chat-buttons">
                      <button title="Ответить" onClick={()=>{setReply(m.id);editor.current?.focus()}}><Reply size={14}/></button>
                      <button title="Реакция" onClick={()=>toggleActions(actions===m.id?'':m.id)}><SmilePlus size={14}/></button>
                      {(m.identity===self || canRemove(m.identity)) && <button title="Удалить сообщение" onClick={()=>confirmRemove(m.id)}><Trash2 size={13}/></button>}
                    </div>
                  </div>
                  {removing===m.id && <div className="chat-confirm"><button onClick={()=>void action('delete',m.id)}>Удалить</button><button onClick={()=>confirmRemove('')}>Отмена</button></div>}
                  {m.replyTo && <small className="chat-quote">{parent ? parent.name + ' · ' + (parent.text || 'Изображение') : 'Ответ на недоступное сообщение'}</small>}
                  {m.text && <p className="room-chat-text">{renderMessageText(m.text)}</p>}
                  {m.expired && <small>Изображение больше не хранится</small>}
                  {m.hasImage && (
                    <button
                      type="button"
                      className="room-chat-img-btn"
                      onClick={() => void action('image',m.id)}
                      aria-label="Открыть изображение"
                    >
                      {m.image ? <img src={encodedDataUrl(m.image)} alt="" loading="lazy" onLoad={()=>{if(stick.current && listRef.current)listRef.current.scrollTop=listRef.current.scrollHeight}}/> : 'Открыть изображение'}
                    </button>
                  )}
                  {actions===m.id && <div className="chat-reactions">
                    {['👍','❤️','😂','🔥','👀','👎'].map(symbol=><button key={symbol} onClick={()=>void action('reaction',m.id,symbol)}>{symbol}</button>)}
                  </div>}
                  {!!m.reactions && <div className="chat-reactions">
                    {Object.entries(m.reactions).map(([symbol,ids])=><button key={symbol} aria-pressed={ids.includes(self)} onClick={()=>void action('reaction',m.id,symbol)}>{symbol} {ids.length}</button>)}
                  </div>}
                </div>
              </div>
            );
          })
        )}
      </div>

      {replying && <div className="chat-reply"><Reply size={14}/><span>{replying.name} · {replying.text || 'Изображение'}</span><button aria-label="Отменить ответ" onClick={()=>setReply('')}><X size={14}/></button></div>}
      {choices.length>0 && <div className="chat-mentions">{choices.map(p=><button key={p.identity} onClick={()=>mention(p.name,true)}><AtSign size={13}/>{p.name}</button>)}</div>}
      {busy && <small role="status">Подготовка изображения…</small>}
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
          ref={editor} disabled={sending} rows={1}
          maxLength={800}
          value={text}
          placeholder="Сообщение или Ctrl+V…"
          onPaste={handlePaste}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Tab' && choices.length) {e.preventDefault();mention(choices[0].name,true);return;}
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
        <button
          type="submit"
          className="icon-btn room-chat-send"
          disabled={busy || sending || (!text.trim() && !pendingImage)}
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
          <button type="button" className="btn-ghost chat-copy" onClick={e=>{e.stopPropagation();void copy()}}><Copy size={15}/>{copied?'Скопировано':'Скопировать'}</button>
          <img ref={photo} src={lightbox.src} alt="Изображение из чата" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </aside>
  );
};
