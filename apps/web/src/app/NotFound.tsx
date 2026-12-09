import { Compass } from 'lucide-react'
import { Link } from 'react-router'
import { EmptyState } from '@/components/EmptyState.tsx'

export function NotFound() {
  return (
    <div className="grid h-full place-items-center pt-safe pb-safe">
      <EmptyState
        icon={<Compass />}
        title="Page not found"
        description="This link doesn't lead anywhere in ReelForge."
        action={
          <Link
            to="/"
            className="pressable inline-flex h-11 items-center rounded-full bg-accent px-5 font-semibold text-accent-fg hover:bg-accent-hover"
          >
            Back to projects
          </Link>
        }
      />
    </div>
  )
}
