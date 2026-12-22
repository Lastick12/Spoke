import React, { useState } from 'react';
import { Play, Trash2, Upload } from 'lucide-react';
import type { NotificationCue, UserSettings } from '../types';
import { playCue } from '../audio/sounds';

const cues: { id: NotificationCue; label: string }[] = [
  { id: 'join', label: 'Вход в комнату' },
  { id: 'leave', label: 'Выход из комнаты' },
  { id: 'stream', label: 'Начало показа экрана' },
];

function readAudio(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Не удалось прочитать звук.'));
    reader.onerror = () => reject(new Error('Не удалось прочитать звук.'));
    reader.readAsDataURL(file);
  });
}

function checkDuration(dataUrl: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const audio = new Audio(dataUrl);
    audio.onloadedmetadata = () => audio.duration <= 10 ? resolve() : reject(new Error('Звук должен быть короче 10 секунд.'));
    audio.onerror = () => reject(new Error('Нужен поддерживаемый аудиофайл MP3, WAV или OGG.'));
  });
}

export function NotificationSettings({ settings, onChange }: {
  settings: UserSettings;
  onChange: (patch: Partial<UserSettings>) => void;
}) {
  const [error, setError] = useState('');
  const choose = async (cue: NotificationCue, file?: File) => {
    if (!file) return;
    setError('');
    try {
      if (file.size > 256 * 1024) throw new Error('Звук должен быть не больше 256 КБ.');
      const dataUrl = await readAudio(file);
      await checkDuration(dataUrl);
      onChange({ notificationSounds: { ...settings.notificationSounds, [cue]: dataUrl } });
    } catch (err) { setError(err instanceof Error ? err.message : 'Не удалось загрузить звук.'); }
  };
  return <div className="settings-stack notification-settings">
    <label className="checkbox-row"><input type="checkbox" checked={settings.soundEffects} onChange={event => onChange({ soundEffects: event.target.checked })}/>
      <span>Звуковые сигналы Spoke</span></label>
    <p className="help-text">Свои файлы хранятся на этом устройстве. В статусе «Не беспокоить» сигналы входа, выхода и показа экрана отключаются.</p>
    <div className="sound-list">{cues.map(cue => <div className="sound-row" key={cue.id}>
      <span>{cue.label}</span><small>{settings.notificationSounds[cue.id] ? 'Свой звук' : 'Стандартный'}</small>
      <button type="button" className="icon-btn" title="Прослушать" disabled={!settings.soundEffects} onClick={() => playCue(cue.id)}><Play size={15}/></button>
      <label className="icon-btn file-button" title="Выбрать звук"><Upload size={15}/><input type="file" accept="audio/mpeg,audio/wav,audio/ogg"
        onChange={event => { void choose(cue.id, event.target.files?.[0]); event.target.value = ''; }}/></label>
      {settings.notificationSounds[cue.id] && <button type="button" className="icon-btn" title="Вернуть стандартный"
        onClick={() => { const next = { ...settings.notificationSounds }; delete next[cue.id]; onChange({ notificationSounds: next }); }}><Trash2 size={15}/></button>}
    </div>)}</div>
    {error && <div className="error-box">{error}</div>}
  </div>;
}
