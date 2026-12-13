import { useEffect, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000

export function UpdateBanner() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null)

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url: string, reg: ServiceWorkerRegistration | undefined) {
      if (reg) setRegistration(reg)
    },
  })

  useEffect(() => {
    if (!registration) return
    const id = setInterval(() => registration.update(), UPDATE_CHECK_INTERVAL_MS)
    return () => clearInterval(id)
  }, [registration])

  if (!needRefresh) return null

  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-50 flex justify-center sm:bottom-[calc(1rem+env(safe-area-inset-bottom,0px))]">
      <div className="pointer-events-auto flex min-w-0 items-center gap-3 rounded-lg border border-neon-cyan/30 bg-bg-card px-3 py-2 shadow-lg sm:px-4">
        <span role="status" className="min-w-0 font-mono text-sm text-text-primary">
          New version available
        </span>
        <button
          type="button"
          onClick={() => updateServiceWorker(true)}
          className="min-h-11 shrink-0 rounded bg-neon-cyan px-3 py-1 font-mono text-xs font-medium text-bg-primary transition-opacity hover:opacity-80"
        >
          Update
        </button>
      </div>
    </div>
  )
}
