import React, { useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import type { InterfaceTheme, UserSettings } from '../types';
import { resizeWebP } from '../imageAssets';

const themes: { value: InterfaceTheme; label: string }[] = [
  { value: 'dark', label: 'Тёмная' },
  { value: 'light', label: 'Светлая' },
  { value: 'amoled', label: 'AMOLED' },
];
const accents = ['#5865f2', '#2477d4', '#0d9f84', '#d58a24', '#d45087', '#8758d8'];

export function AppearanceSettings({ settings, onChange }: {
  settings: UserSettings;
  onChange: (patch: Partial<UserSettings>) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const chooseBackground = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const image = await resizeWebP(file, 1600, 900, 1024 * 1024, false);
      onChange({ backgroundImage: image.dataUrl });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обработать фон.');
    } finally { setBusy(false); }
  };
  return <div className="settings-stack appearance-settings">
    <div className="field"><span>Тема</span><div className="theme-picker">{themes.map(theme =>
      <button key={theme.value} type="button" className={`theme-choice ${theme.value} ${settings.theme === theme.value ? 'active' : ''}`}
        onClick={() => onChange({ theme: theme.value })}><span className="theme-sample"><i/><i/><i/></span>{theme.label}</button>)}</div>
    </div>
    <div className="field"><span>Акцентный цвет</span><div className="accent-picker">{accents.map(color =>
      <button key={color} type="button" className={`color-swatch ${settings.accentColor === color ? 'active' : ''}`}
        style={{ backgroundColor: color }} title={color} onClick={() => onChange({ accentColor: color })}/>)}
      <label className="custom-color" title="Свой цвет"><input type="color" value={settings.accentColor} onChange={event => onChange({ accentColor: event.target.value })}/><span>+</span></label>
    </div></div>
    <div className="field"><span>Плотность интерфейса</span><div className="segmented">
      <button type="button" className={settings.density === 'comfortable' ? 'active' : ''} onClick={() => onChange({ density: 'comfortable' })}>Обычная</button>
      <button type="button" className={settings.density === 'compact' ? 'active' : ''} onClick={() => onChange({ density: 'compact' })}>Компактная</button>
    </div><p className="help-text">Компактный режим уменьшает отступы и показывает больше комнат и участников.</p></div>
    <div className="background-setting">
      <div className="field-row"><div><strong>Фоновое изображение</strong><p className="help-text">Хранится только на этом устройстве и не отправляется на сервер.</p></div>
        <label className="btn-ghost file-button"><ImagePlus size={15}/>Выбрать<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
          onChange={event => { void chooseBackground(event.target.files?.[0]); event.target.value = ''; }}/></label>
      </div>
      {settings.backgroundImage && <div className="background-preview" style={{ backgroundImage: `url("${settings.backgroundImage}")` }}>
        <span style={{ backgroundColor: `rgba(0,0,0,${settings.backgroundDim / 100})` }}/>
        <button type="button" className="icon-btn" title="Удалить фон" onClick={() => onChange({ backgroundImage: '' })}><Trash2 size={16}/></button>
      </div>}
    </div>
    <label className="field"><div className="field-row"><span>Затемнение фона</span><span className="vol-label">{settings.backgroundDim}%</span></div>
      <input type="range" min={0} max={80} value={settings.backgroundDim} disabled={!settings.backgroundImage} onChange={event => onChange({ backgroundDim: Number(event.target.value) })}/></label>
    <label className="field"><div className="field-row"><span>Размытие фона</span><span className="vol-label">{settings.backgroundBlur}</span></div>
      <input type="range" min={0} max={20} value={settings.backgroundBlur} disabled={!settings.backgroundImage} onChange={event => onChange({ backgroundBlur: Number(event.target.value) })}/></label>
    {error && <div className="error-box">{error}</div>}
  </div>;
}
