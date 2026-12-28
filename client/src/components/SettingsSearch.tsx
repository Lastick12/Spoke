import React, { useState } from 'react';
import { Search, ChevronRight } from 'lucide-react';
import type { UserSettings } from '../types';

const sections = {
  audio:'Звук', hotkeys:'Клавиши', network:'Связь', app:'Приложение',
  profile:'Профиль', appearance:'Внешний вид', notifications:'Уведомления'
};
type Tab = keyof typeof sections;
const options: [Tab, string, string, string?][] = [
  ['audio','Микрофон и наушники','устройство гарнитура вывод ввод динамики'],
  ['audio','Профили микрофона','колонки шумная комната студийный','[data-mic-profile]'],
  ['audio','Проверить микрофон','громкость чувствительность усиление порог тест','.dsp-box'],
  ['audio','Подавление шума и эха','шумоподавление rnnoise компрессор колонки','.dsp-toggles'],
  ['audio','Когда включать микрофон','голос по кнопке ptt активация','.settings-stack .segmented'],
  ['hotkeys','Горячие клавиши','кнопка мыши микрофон отключить звук mute ptt'],
  ['network','Способ связи','сеть подключение резервный сервер интернет udp tcp'],
  ['network','Только голос','трафик экономия показ экрана','.voice-only-setting'],
  ['network','Диагностика связи','пинг задержка потери отчёт экспорт','.connection-details'],
  ['app','Запуск и сворачивание','трей вход windows автозапуск'],
  ['app','Обновления','github проверить версия','[data-updates]'],
  ['app','Режим разработчика','dev mode расширенные настройки','#dev-mode'],
  ['profile','Профиль и имя','ник статус аватар баннер цвет описание сервер'],
  ['appearance','Внешний вид','фон тема оформление светлый тёмный цвет прозрачность яркость'],
  ['notifications','Звуки уведомлений','сообщение отключение собственные эффекты'],
];

export function SettingsSearch({ select }: { select: (tab: Tab) => void }) {
  const [query, set] = useState('');
  const words = query.trim().toLowerCase().replaceAll('ё','е').split(/\s+/);
  const hits = options.filter(([tab,title,hints]) =>
    words.every(word => (sections[tab]+' '+title+' '+hints).toLowerCase().replaceAll('ё','е').includes(word)));
  function choose([tab,,, selector]: typeof options[number]) {
    set('');
    select(tab);
    requestAnimationFrame(() => {
      const area = document.querySelector<HTMLElement>('.preferences .settings-content');
      const el = (selector && area?.querySelector<HTMLElement>(selector)) || area;
      el?.scrollIntoView({block:'center'});
      el?.querySelector<HTMLElement>('input:not([type=file]),select,button')?.focus({preventScroll:true});
    });
  }
  return <div className="settings-find" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))set('')}}>
    <Search size={14}/>
    <input aria-label="Поиск по настройкам" type="search" placeholder="Найти настройку" value={query} onChange={e=>set(e.target.value)}
      onKeyDown={e=>{
        if(e.key==='Escape' && query){ e.preventDefault(); e.stopPropagation(); set(''); }
        if(e.key==='Enter' && query && hits[0]) { e.preventDefault(); choose(hits[0]); }
        if(e.key==='ArrowDown'){ e.preventDefault(); e.currentTarget.parentElement?.querySelector('button')?.focus(); }
      }}/>
    {query.trim() && <div className="settings-hits" onKeyDown={e=>{
      const row = e.target as HTMLElement;
      if(e.key==='ArrowDown') (row.nextElementSibling as HTMLElement)?.focus();
      if(e.key==='ArrowUp') ((row.previousElementSibling || row.parentElement?.previousElementSibling) as HTMLElement)?.focus();
      if(e.key==='Escape'){ e.preventDefault(); set(''); }
    }}>
      {hits.map(entry=><button type="button" key={entry[1]} onClick={()=>choose(entry)}>
        <span>{entry[1]}<small>{sections[entry[0]]}</small></span><ChevronRight size={14}/></button>)}
      {!hits.length && <p>Совпадений нет</p>}
    </div>}
  </div>;
}

const presets = [
  { title: 'Наушники', denoiser:'rnnoise', echoCancellation:false, vadThreshold:12, highPassEnabled:true, compressorEnabled:true },
  { title: 'Колонки', denoiser:'rnnoise', echoCancellation:true, vadThreshold:15, highPassEnabled:true, compressorEnabled:true },
  { title: 'Шумная комната', denoiser:'rnnoise', echoCancellation:false, vadThreshold:24, highPassEnabled:true, compressorEnabled:false },
  { title: 'Студийный микрофон', denoiser:'off', echoCancellation:false, vadThreshold:6, highPassEnabled:false, compressorEnabled:false },
] as const;

export function MicrophoneProfiles({settings, onChange}: {settings: UserSettings; onChange:(p: Partial<UserSettings>) => void}) {
  const index = presets.findIndex(({title,...p}) => Object.entries(p).every(([k,v])=>settings[k as keyof UserSettings] === v)
    && !settings.autoGainControl && !settings.clarityEqEnabled);
  return <label className="field" data-mic-profile><span>Профиль микрофона</span>
    <select value={index} onChange={e=>{
      const {title, ...preset} = presets[Number(e.target.value)];
      onChange({...preset, preferredDenoiser:'rnnoise', autoGainControl:false, clarityEqEnabled:false});
    }}>
      {index === -1 && <option value="-1" disabled>Свой</option>}
      {presets.map((p,i)=><option key={i} value={i}>{p.title}</option>)}
    </select>
    <small className="help-text">Настраивает обработку голоса. Громкость, устройства и способ включения не изменятся.</small>
  </label>;
}
