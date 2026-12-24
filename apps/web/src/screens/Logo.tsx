/**
 * The ReelForge mark (public/icons/icon.svg without its tile): an R cut across, the lower part
 * slid along, which is what editing is. Inline so it never flashes.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="116 92 288 328" fill="currentColor" aria-hidden className={className}>
      <path d="M116 92H280A106 106 0 0 1 280 304H116Z" />
      <path d="M164 330H284L404 420H164Z" />
    </svg>
  )
}
