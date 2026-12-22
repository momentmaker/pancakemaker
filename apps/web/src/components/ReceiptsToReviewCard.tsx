import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useReceipts } from '../hooks/useReceipts'
import { useUnlinkedReceipts, withoutStored } from '../hooks/useUnlinkedReceipts'
import { Card } from './Card'

export function ReceiptsToReviewCard(): ReactNode {
  const receipts = useReceipts()
  const rows = useUnlinkedReceipts()
  if (!receipts) return null
  const count = rows.length + withoutStored(receipts.waiting, rows).length
  if (count === 0) return null
  return (
    <Card className="mt-4">
      <Link to="/receipts" className="flex items-center justify-between text-sm" data-fhint>
        <span>
          {count} {count === 1 ? 'receipt' : 'receipts'} to review
        </span>
        <span aria-hidden="true">→</span>
      </Link>
    </Card>
  )
}
