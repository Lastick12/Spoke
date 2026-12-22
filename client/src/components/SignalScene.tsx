import { useId } from 'react';

// Shared by the empty server library and the lobby. No network assets.
export function SignalScene() {
  const id = useId().replaceAll(':', '');
  return <svg className="signal-scene" viewBox="0 0 360 172" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={id + 'sky'} x2="0" y2="1">
        <stop stopColor="#383d83"/><stop offset="1" stopColor="#a394ff"/>
      </linearGradient>
      <path id={id + 'tree'} d="M0 0 -6 15 -3 14 -9 24 -5 23 -11 34 -2 32 -2 38 2 38 2 32 11 34 5 23 9 24 3 14 6 15Z"/>
      <path id={id + 'star'} d="M0 -4 1 -1 4 0 1 1 0 4 -1 1 -4 0 -1 -1Z"/>
    </defs>
    <path d="M39 124C41 89 70 67 104 66C149 -18 261 -8 285 77Q324 84 329 126Q190 198 39 124" fill={'url(#' + id + 'sky)'}/>
    <g fill="#e1e4ff">
      <path d="M118 59a16 16 0 0 0 26 15 18 18 0 0 1-26-15"/>
      {[[170,36],[242,56],[88,89],[277,104],[151,77],[226,21],[59,63],[302,55]].map(([x,y]) =>
        <use key={x} href={'#'+id+'star'} x={x} y={y}/>)}
      <circle cx="144" cy="50" r="1.5"/><circle cx="206" cy="26" r="1.6"/>
      <circle cx="128" cy="88" r="1.5"/><circle cx="264" cy="85" r="1.6"/>
      <path d="M68 106h59q-4-7-12-5-7-17-23-5-14-2-24 10M230 79h85q-6-8-20-6-14-21-26-4-12-3-18 6Z" opacity=".42"/>
    </g>
    <path fill="#6465be" d="M17 133 89 105 112 112 153 89 211 115 264 90 340 135 180 158Z"/>
    <path fill="#41478e" d="M24 134 63 116 96 124 117 117 156 131 203 112 236 114 275 104 344 136 179 158Z"/>
    <g fill="none" strokeLinecap="round">
      <path d="M185 130 198 60 212 130 189 112 206 95 194 83 200 75M191 96 208 113 184 131" stroke="#24295b" strokeWidth="3" strokeLinejoin="round"/>
      <path d="M187 72q-12-12 0-24m22 0q12 12 0 24M180 79q-19-19 0-38m36 0q19 19 0 38" stroke="#edeaff" strokeWidth="3.5"/>
      <circle cx="198" cy="60" r="5" fill="#ffb5a0"/>
    </g>
    <path fill="#2a305f" d="M6 138Q49 117 116 136Q187 102 278 133Q326 122 355 137Q177 187 6 138"/>
    <path fill="#181e46" d="M25 141Q59 129 126 145Q193 161 250 137Q282 123 342 140Q177 193 25 141"/>
    <g fill="#191e47">
      {[[44,102,1.1],[66,83,1.65],[86,111,.89],[106,117,.8],[262,105,1.1],[285,85,1.5],[310,112,.82],[329,102,1]].map(([x,y,k]) =>
        <use key={x} href={'#'+id+'tree'} transform={'translate('+x+' '+y+') scale('+k+')'}/>)}
      <path d="M131 134v-18l16-12 16 12v17Z"/><path d="M125 117l22-18 22 17-4 3-18-14-18 15Z"/>
    </g>
    <path fill="#ffd7a3" d="M138 117h6v7h-6Zm11 0h6v7h-6Z"/>
    <path fill="#8688e9" d="M171 133q66 2 26 11 26-9-26-11M92 147q37 1 65 9-45-5-65-9M209 157l51-11q-15 8-51 11"/>
  </svg>;
}
