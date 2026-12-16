/** The ReelForge mark (public/icons/icon.svg without its tile), inline so it never flashes. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="136 60 240 392" aria-hidden className={className}>
      <rect x="157" y="80" width="198" height="352" rx="56" fill="currentColor" />
      <path d="M226 192L226 320L326 256Z" fill="#E8431A" />
    </svg>
  )
}
