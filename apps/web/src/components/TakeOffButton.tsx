import type { ReactNode } from 'react'
import { Button } from './Button'

interface TakeOffButtonProps {
  fileName: string
  onTakeOff: () => void
}

export function TakeOffButton({ fileName, onTakeOff }: TakeOffButtonProps): ReactNode {
  return (
    <Button
      variant="ghost"
      className="min-h-11"
      aria-label={`Take off without adding: ${fileName}`}
      onClick={onTakeOff}
    >
      Take off without adding
    </Button>
  )
}
