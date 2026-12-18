const paths = {
  bell: 'M4 17h16l-2-4V9a6 6 0 0 0-12 0v4zM10 20q2 3 4 0',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  back: 'm14 5-7 7 7 7',
  home: 'M3 11 12 3l9 8M5.5 10v10h4.25v-5h4.5v5h4.25V10',
  shelf: 'M2 12h6l2 3h4l2-3h6M2 12l3.45-6.9A2 2 0 0 1 7.24 4h9.52a2 2 0 0 1 1.79 1.1L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z',
  weather: 'M17.5 19H7a4 4 0 0 1-.8-7.92A5.5 5.5 0 0 1 16.9 9.5a3.5 3.5 0 0 1 .6 6.95V19Z',
  calendar: 'M3 10h18M8 2v4m8-4v4M6 4h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z',
  clipboard: 'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2M8 2h8v4H8z',
  extensions: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 17.5h7 M17.5 14v7',
  agents: 'm4 17 6-6-6-6m8 14h8',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-1.5a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-3-2c1.65 0 3 .9 3 2Zm11-2a3 3 0 1 1-3-2c1.65 0 3 .9 3 2Z',
  upload: 'M12 16V4m-4 4 4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6',
  close: 'm6 6 12 12m0-12L6 18',
  check: 'm4 13 5 5L20 7',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6',
  plus: 'M12 5v14M5 12h14',
  trash: 'M3 6h18M8 6V4h8v2m-1 0v14a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2V6',
  edit: 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z',
  up: 'm18 15-6-6-6 6',
  down: 'm6 9 6 6 6-6',
  download: 'M12 3v12m-4-4 4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  speaker: 'M3 9h4l5-4v14l-5-4H3zm12 0a4 4 0 0 1 0 6m3-8a7 7 0 0 1 0 10',
  headphones: 'M3 14v-2a9 9 0 0 1 18 0v2M3 13h4v7H3zm14 0h4v7h-4z',
  bluetooth: 'M12 2v20l6-5-12-10m0 10L18 7l-6-5',
  display: 'M3 4h18v13H3zm5 17h8m-4-4v4',
  airplay: 'M4 16H3V4h18v12h-1m-8-1 5 6H7z',
  usb: 'M12 20V3m-3 3 3-3 3 3m-3 9-5-4V8m5 9 5-4v-3',
  sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2',
  keyboard: 'M3 6h18v12H3zm4 4h.01m3 0h.01m4 0h.01m3 0h.01m-10 4h10',
} as const

const filled = {
  previous: 'M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z',
  next: 'M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z',
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm7 0h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
} as const

export type IconName = keyof typeof paths | keyof typeof filled

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const fill = filled[name as keyof typeof filled]
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
    fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'}
    strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d={fill ?? paths[name as keyof typeof paths]} />
  </svg>
}

export function Ear({ side }: { side: 'left' | 'right' }) {
  return <svg className={`notch-ear ${side}`} viewBox="0 0 16 16" aria-hidden="true">
    <path d="M0 0H16V16C16 7.163 8.837 0 0 0Z" fill="var(--black)" />
  </svg>
}
