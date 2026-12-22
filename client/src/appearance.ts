import type { InterfaceTheme } from './types';

type Palette = {
  canvas: string;
  panel: string;
  rail: string;
  popup: string;
  bg0: string;
  bg1: string;
  bg2: string;
  bg3: string;
  text0: string;
  text1: string;
  text2: string;
};

const light: Palette = {
  canvas: '#ffffff', panel: '#f3f4f7', rail: '#e4e6eb', popup: '#ffffff',
  bg0: '#ffffff', bg1: '#f2f3f5', bg2: '#e3e5e8', bg3: '#d4d7dc',
  text0: '#313338', text1: '#4e5058', text2: '#62656e',
};
const lightEnd: Palette = {
  canvas: '#747477', panel: '#747477', rail: '#747477', popup: '#747477',
  bg0: '#747477', bg1: '#747477', bg2: '#747477', bg3: '#747477',
  text0: '#000000', text1: '#000000', text2: '#000000',
};
const darkStart: Palette = {
  canvas: '#747477', panel: '#747477', rail: '#747477', popup: '#747477',
  bg0: '#747477', bg1: '#747477', bg2: '#747477', bg3: '#747477',
  text0: '#ffffff', text1: '#ffffff', text2: '#ffffff',
};
const dark: Palette = {
  canvas: '#1d1d21', panel: '#19191d', rail: '#111113', popup: '#232327',
  bg0: '#18181c', bg1: '#212126', bg2: '#2b2b31', bg3: '#3a3b43',
  text0: '#f3f3f6', text1: '#c5c6cf', text2: '#9c9eac',
};
const amoled: Palette = {
  canvas: '#050505', panel: '#060607', rail: '#000000', popup: '#121214',
  bg0: '#000000', bg1: '#070707', bg2: '#151515', bg3: '#252525',
  text0: '#f5f5f7', text1: '#b9b9bf', text2: '#929299',
};

function mix(from: string, to: string, amount: number) {
  const values = [1, 3, 5].map(offset => {
    const start = parseInt(from.slice(offset, offset + 2), 16);
    const end = parseInt(to.slice(offset, offset + 2), 16);
    return Math.round(start + (end - start) * amount).toString(16).padStart(2, '0');
  });
  return `#${values.join('')}`;
}

function blend(from: Palette, to: Palette, amount: number): Palette {
  return Object.fromEntries(Object.entries(from).map(([key, value]) =>
    [key, mix(value, to[key as keyof Palette], amount)])) as unknown as Palette;
}

export function normalizeThemeBrightness(value: unknown, fallback = 75) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(100, Math.round(numeric))) : fallback;
}

export function themeBrightnessLabel(value: number) {
  if (value === 0) return 'Светлая';
  if (value === 100) return 'AMOLED';
  if (value < 50) return 'Светлый серый';
  if (value < 75) return 'Графитовая';
  return 'Тёмная';
}

export function appearanceForBrightness(input: number) {
  const brightness = normalizeThemeBrightness(input);
  const mode = brightness < 50 ? 'light' : 'dark';
  let palette: Palette;
  if (brightness < 50) palette = blend(light, lightEnd, brightness / 50);
  else if (brightness < 75) palette = blend(darkStart, dark, (brightness - 50) / 25);
  else palette = blend(dark, amoled, (brightness - 75) / 25);
  const lightMode = mode === 'light';
  const roleOriginal = brightness < 50 ? 50 - brightness : brightness < 75 ? (brightness - 50) * 4 : 100;
  const colors = {
    '--bg-0': palette.bg0,
    '--bg-1': palette.bg1,
    '--bg-2': palette.bg2,
    '--bg-3': palette.bg3,
    '--canvas': palette.canvas,
    '--panel-bg': palette.panel,
    '--rail-bg': palette.rail,
    '--popup': palette.popup,
    '--text-0': palette.text0,
    '--text-1': palette.text1,
    '--text-2': palette.text2,
    '--border': lightMode ? '#00000024' : '#ffffff19',
    '--line': lightMode ? '#00000012' : '#ffffff12',
    '--panel-hover': lightMode ? '#0e1a340c' : '#ffffff0e',
    '--selection': lightMode ? '#15224415' : '#ffffff17',
    '--menu-shadow': lightMode ? '0 8px 26px #13254b1a, 0 2px 6px #13254b10' : '0 8px 26px #0005, 0 2px 6px #0003',
    '--tip-bg': lightMode ? '#1e2028' : '#111116',
    '--tip-text': '#f3f3f6',
    '--tip-border': lightMode ? '#00000024' : '#ffffff1a',
    '--green': lightMode ? '#12805a' : '#42cf83',
    '--role-original': `${roleOriginal}%`,
    '--role-ink': lightMode ? mix('#0d1018', '#000000', brightness / 50) : '#ffffff',
  };
  const theme: InterfaceTheme = brightness === 100 ? 'amoled' : mode;
  return { brightness, mode, theme, colors };
}
