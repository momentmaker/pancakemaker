import { useId, type ReactNode } from 'react'

interface CompareYearPickerProps {
  years: string[]
  year: string
  onChange: (year: string) => void
}

export function CompareYearPicker({ years, year, onChange }: CompareYearPickerProps): ReactNode {
  const id = useId()
  return (
    <div className="flex items-center gap-2 text-sm text-text-secondary">
      <label htmlFor={id}>Compared with</label>
      <select
        id={id}
        value={year}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-11 rounded-md border border-border-dim bg-bg-primary px-3 font-mono text-base text-text-primary [color-scheme:dark]"
      >
        {years.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    </div>
  )
}
