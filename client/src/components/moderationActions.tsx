import {
  Ban, Mic, MicOff, MonitorOff, MonitorUp, PhoneOff, UserMinus, UserRoundCheck,
} from 'lucide-react';
import type { ParticipantPresence, ServerSession } from '../types';

export type ModerationPerson = Pick<ParticipantPresence, 'identity' | 'name' | 'role' | 'rank' | 'mic' | 'screen'> & {
  banned?: boolean;
  blockIp?: boolean;
};

export type ModerationCommand = {
  [key: string]: unknown;
  action: string;
  name?: string;
  days?: number;
  room?: string;
  identity?: string;
  enabled?: boolean;
  blockIp?: boolean;
};

export const canModerate = (session: ServerSession, p: ModerationPerson, rank = 999) =>
  session.secureRoles && rank < (p.rank ?? 999) && p.role !== 'owner';

export function Actions({ person: p, run, can }: {
  can: (k: string) => boolean;
  person: ModerationPerson;
  run: (cmd: ModerationCommand) => void;
}) {
  const identity = p.identity;
  return <div className="mod-actions">
    {p.banned ? can('ban') && <button onClick={() => run({ action: 'unban', identity })}><UserRoundCheck size={16} />Разбанить</button> : <>
      {can('mic') && <button onClick={() => run({ action: 'mic', identity, enabled: !p.mic })}>
        {p.mic ? <Mic size={16} /> : <MicOff size={16} />}{p.mic ? 'Разрешить микрофон' : 'Запретить микрофон'}
      </button>}
      {can('screen') && <button onClick={() => run({ action: 'screen', identity, enabled: !p.screen })}>
        {p.screen ? <MonitorUp size={16} /> : <MonitorOff size={16} />}{p.screen ? 'Разрешить показ' : 'Запретить показ'}
      </button>}
      {can('kick') && <button onClick={() => run({ action: 'kick', identity })}><UserMinus size={15} />Исключить</button>}
      {can('disconnect') && <button onClick={() => run({ action: 'disconnect', identity })}><PhoneOff size={15} />Отключить от голоса</button>}
      {can('ban') && <>
        <div className="menu-sep" role="separator" />
        <button className="mod-danger" onClick={() => run({ action: 'ban', identity })}><Ban size={15} />Заблокировать…</button>
      </>}
    </>}
  </div>;
}
