export type CallIconName = 'mic' | 'mic-off' | 'camera' | 'camera-off' | 'chat' | 'share' | 'stop-share' | 'leave'

export function CallIcon({ name }: { name: CallIconName }) {
  const off = name === 'mic-off' || name === 'camera-off'

  return <svg viewBox="0 0 28 28" fill="currentColor" aria-hidden="true">
    {(name === 'mic' || name === 'mic-off') && <>
      <rect x="10" y="3" width="8" height="14" rx="4" />
      <path d="M6 13a1 1 0 0 1 2 0 6 6 0 0 0 12 0 1 1 0 0 1 2 0 8 8 0 0 1-7 7.94V23h2.5a1 1 0 0 1 0 2h-7a1 1 0 0 1 0-2H13v-2.06A8 8 0 0 1 6 13Z" />
      <path d="M12 8h2m-2 3h2" className="glyph-cutout" />
    </>}
    {(name === 'camera' || name === 'camera-off') && <>
      <path d="M6 7h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3Zm14 5 4.3-2.7a1 1 0 0 1 1.5.85v7.7a1 1 0 0 1-1.5.85L20 16z" />
      <circle cx="10" cy="14" r="2.6" className="glyph-hole" />
    </>}
    {off && <>
      <path d="m4 4 20 20" className="glyph-cutout glyph-slash" />
      <path d="m4 4 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>}
    {name === 'chat' && <>
      <path d="M7 4h14a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4H12l-5 4v-4a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z" />
      <path d="M8 10.5h12M8 14.5h8" className="glyph-cutout" />
    </>}
    {(name === 'share' || name === 'stop-share') && <>
      <rect x="3" y="6" width="22" height="15" rx="3" />
      <path d="M11 24h6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      {name === 'share'
        ? <path d="M14 17v-7m-3 3 3-3 3 3" className="glyph-cutout" />
        : <rect x="11" y="10.5" width="6" height="6" rx="1" className="glyph-hole" />}
    </>}
    {name === 'leave' && <>
      <path d="M12 5H7a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h5a1.5 1.5 0 0 0 0-3H7V8h5a1.5 1.5 0 0 0 0-3Z" />
      <path d="M12 14h12m-4-4 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </>}
  </svg>
}
