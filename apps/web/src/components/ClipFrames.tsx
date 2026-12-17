/** The three frames of a cut, drawn locally even without a poster or connection. */
export function ClipFrames({ className }: { className: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 132 96" fill="none" className={className}>
      <g transform="rotate(-14 56 52)">
        <rect x="15" y="16" width="49" height="68" rx="7" fill="#879999" />
        <path d="M22 56l12-15 10 10 11-6v28H22z" fill="#425454" />
      </g>
      <g transform="rotate(14 76 52)">
        <rect x="68" y="16" width="49" height="68" rx="7" fill="#dc8465" />
        <path d="M75 49l17 6 18-16v34H75z" fill="#aa4329" />
      </g>
      <rect
        x="38"
        y="5"
        width="56"
        height="82"
        rx="9"
        fill="#252827"
        stroke="var(--rf-surface-2)"
        strokeWidth="3"
      />
      <rect x="44" y="11" width="44" height="61" rx="5" fill="#efcf9e" />
      <circle cx="74" cy="29" r="8" fill="#ed552a" />
      <path d="M44 42l12-9 19 14 13-6v24H44z" fill="#927456" />
      <path d="M44 50l10-5 12 5 22-13v30a5 5 0 0 1-5 5H49a5 5 0 0 1-5-5z" fill="#385354" />
      <path d="M44 55l13-2 16 5 15-6v15a5 5 0 0 1-5 5H49a5 5 0 0 1-5-5z" fill="#172f31" />
      <path d="M47 79h38" stroke="#747879" strokeWidth="2" strokeLinecap="round" />
      <path d="M47 79h15" stroke="#ff794c" strokeWidth="2" strokeLinecap="round" />
      <path d="M63 75v8" stroke="white" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}
