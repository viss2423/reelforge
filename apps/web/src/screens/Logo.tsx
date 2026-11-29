/** The ReelForge mark (same geometry as public/icons/icon.svg), inline so it never flashes. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" aria-hidden className={className}>
      <rect width="512" height="512" rx="112" fill="#FFB224" />
      <rect
        x="157"
        y="80"
        width="198"
        height="352"
        rx="46"
        fill="none"
        stroke="#1A1200"
        strokeWidth="30"
      />
      <path d="M228 198L228 314L322 256Z" fill="#1A1200" />
    </svg>
  )
}
