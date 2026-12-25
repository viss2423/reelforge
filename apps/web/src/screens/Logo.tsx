/**
 * The ReelForge mark (public/icons/icon.svg without its tile): play, cut into three shots that
 * get longer. Inline so it never flashes.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="118 84 326 344" fill="currentColor" aria-hidden className={className}>
      <path d="M118 84L186 119.9V392.1L118 428Z" />
      <path d="M210 132.5L300 180V332L210 379.5Z" />
      <path d="M324 192.7L444 256L324 319.3Z" />
    </svg>
  )
}
