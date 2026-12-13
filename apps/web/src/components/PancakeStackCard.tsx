import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps } from 'react'
import { Card } from './Card'

const PancakeStack = lazy(() => import('./PancakeStack'))

export function PancakeStackCard(props: ComponentProps<typeof PancakeStack>) {
  const section = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const node = section.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const fallback = (
    <div aria-hidden="true" className="mt-3 min-h-96 rounded-lg bg-bg-primary/40 md:min-h-72" />
  )
  return (
    <section ref={section} aria-labelledby="pancake-stack-title" className="mt-6">
      <Card>
        <h2
          id="pancake-stack-title"
          className="font-mono text-base font-semibold text-text-primary"
        >
          Pancake Stack
        </h2>
        {visible ? (
          <Suspense fallback={fallback}>
            <PancakeStack {...props} />
          </Suspense>
        ) : (
          fallback
        )}
      </Card>
    </section>
  )
}
