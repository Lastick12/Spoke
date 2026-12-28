import { randomUUID } from 'node:crypto';
import { validateChatWebP } from './assets.js';

interface Message {
  id: string;
  roomId: string;
  identity: string;
  name: string;
  text: string;
  time: number;
  replyTo?: string;
  image?: string; // small preview only
  hasImage?: boolean;
  expired?: boolean;
  reactions?: Record<string, string[]>;
}
type Actor = { identity: string; name: string; canDelete: (author: string) => boolean };
export type ChatInput = { roomId?: string; ticket?: string; text?: string; image?: string; preview?: string;
  replyTo?: string; id?: string; reaction?: string };
type Event = {type: 'roomChat' | 'chatChanged'; message: Message} | {type:'chatDeleted'; id: string; roomId: string};

export class RoomChatStore {
  private rooms = new Map<string, Message[]>();
  private images = new Map<string, {message: Message; data: string; bytes: number}>();
  private bytes = 0;
  private rates = new Map<string, {count:number; until:number}>();

  private removeImage(m: Message) {
    const file = this.images.get(m.id);
    if (!file) return;
    this.bytes -= file.bytes;
    this.images.delete(m.id);
    delete m.image;
    delete m.hasImage;
    m.expired = true;
  }
  clear(room: string) {
    this.rooms.get(room)?.forEach(m => this.removeImage(m));
    this.rooms.delete(room);
  }
  allow(identity:string, read: boolean) {
    const now = Date.now();
    const key = (read ? 'get:' : 'post:') + identity;
    if (this.rates.size >= 300) for (const [k,v] of this.rates) if (now >= v.until) this.rates.delete(k);
    let rate = this.rates.get(key);
    if (!rate || now >= rate.until) {
      rate = {count:0,until:now+5000};
      this.rates.set(key,rate);
    }
    return ++rate.count <= (read ? 20 : 6);
  }

  run(route: string, roomId: string, actor: Actor, input: ChatInput, send: (event: Event) => void) {
    const list = this.rooms.get(roomId) ?? [];
    const ok = (fields: Record<string,unknown> = {}) => ({status:200, body:{ok:true, ...fields}});
    const fail = (error:string,status=400) => ({status,body:{ok:false,error}});
    if (route === 'history') return ok({messages:list});
    const {identity,name} = actor;
    if (route !== 'send') {
      const m = list.find(entry => entry.id === input.id);
      if (!m) return fail('Сообщение уже недоступно.',404);
      if (route === 'image') {
        const image = this.images.get(m.id);
        return image ? ok({image:image.data}) : fail('Срок хранения изображения истёк.',404);
      }
      if (route === 'delete') {
        if (m.identity !== identity && !actor.canDelete(m.identity)) return fail('Недостаточно прав.',403);
        this.removeImage(m);
        list.splice(list.indexOf(m),1);
        send({type:'chatDeleted', id:m.id, roomId});
      } else if (route === 'reaction') {
        const key = input.reaction;
        if (!key || !['👍','❤️','😂','🔥','👀','👎'].includes(key)) return fail('Неизвестная реакция.');
        const reactions = m.reactions ??= {};
        const users = new Set(reactions[key]);
        if (users.has(identity)) users.delete(identity);
        else if (users.size < 100) users.add(identity);
        else return fail('Слишком много реакций.');
        if (users.size) reactions[key] = [...users]; else delete reactions[key];
        send({type:'chatChanged',message:m});
      } else return fail('Неизвестное действие.');
      return ok();
    }

    const text = typeof input.text === 'string' ? input.text.trim().slice(0,800) : '';
    if (!text && !input.image) return fail('Введите текст или прикрепите изображение.');
    if (input.replyTo && !list.some(m => m.id === input.replyTo)) return fail('Исходное сообщение уже недоступно.');
    const m: Message = {id:randomUUID(),roomId,identity,name,text,time:Date.now()};
    if (input.replyTo) m.replyTo = input.replyTo;
    if (input.image) {
      try {
        const data = validateChatWebP(input.image);
        if (input.preview) m.image = validateChatWebP(input.preview,360,360,24*1024);
        else if (data.length < 32768) m.image = data;
        m.hasImage = true;
        const bytes = data.length + (m.image?.length ?? 0);
        this.images.set(m.id,{message:m,data,bytes});
        this.bytes += bytes;
      } catch { return fail('Нужна картинка WebP до 220 КБ и миниатюра до 24 КБ.'); }
    }
    list.push(m);
    this.rooms.set(roomId,list);
    if (list.length > 50) this.removeImage(list.shift()!);
    for (const file of this.images.values()) {
      if (this.bytes <= 12 * 1024 * 1024) break;
      this.removeImage(file.message);
      if (file.message.roomId === roomId) send({type:'chatChanged', message:file.message});
    }
    send({type:'roomChat',message:m});
    return ok({id:m.id});
  }
}
