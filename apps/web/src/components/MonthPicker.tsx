import { addMonths, currentMonth, formatMonth } from '@pancakemaker/ledger/month'
import { PeriodPicker } from './PeriodPicker'

interface MonthPickerProps {
  month: string
  onChange: (month: string) => void
  nextDisabled?: boolean
  wide?: boolean
}

export function MonthPicker({ month, onChange, nextDisabled, wide }: MonthPickerProps) {
  const now = currentMonth()
  return (
    <PeriodPicker
      label={formatMonth(month)}
      unit="month"
      previous={() => onChange(addMonths(month, -1))}
      previousDisabled={month === '1900-01'}
      next={() => onChange(addMonths(month, 1))}
      nextDisabled={nextDisabled || month === '9999-12'}
      goToCurrent={month === now ? undefined : () => onChange(now)}
      wide={wide}
    />
  )
}
