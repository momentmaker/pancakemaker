interface PeriodPickerProps {
  label: string
  unit: 'month' | 'year'
  previous: () => void
  next: () => void
  previousDisabled?: boolean
  nextDisabled?: boolean
  goToCurrent?: () => void
  wide?: boolean
}

export function PeriodPicker({
  label,
  unit,
  previous,
  next,
  previousDisabled,
  nextDisabled,
  goToCurrent,
  wide,
}: PeriodPickerProps) {
  const buttonClass =
    'grid size-11 shrink-0 place-items-center rounded-md border border-border-dim bg-bg-card text-text-secondary hover:border-border-glow hover:text-neon-cyan disabled:opacity-35'
  return (
    <div className={`flex min-w-0 items-center gap-2 ${wide ? 'w-full' : 'sm:gap-3'}`}>
      <button
        type="button"
        onClick={previous}
        disabled={previousDisabled}
        className={buttonClass}
        aria-label={`Previous ${unit}`}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M15 6l-6 6 6 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <div className="min-w-0 flex-1 text-center">
        <span className="block font-mono text-sm font-medium text-text-primary">{label}</span>
        {goToCurrent && (
          <button
            type="button"
            className="mt-0.5 rounded px-1.5 font-mono text-xs text-neon-cyan hover:underline"
            onClick={goToCurrent}
          >
            This {unit}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={next}
        disabled={nextDisabled}
        className={buttonClass}
        aria-label={`Next ${unit}`}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M9 6l6 6-6 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  )
}
