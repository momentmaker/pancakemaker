import { useCallback, useState } from 'react'
import { AI_OFF, type AskAi } from '../sync/ai-api'
import { isSignedInAs } from '../sync/api-client'
import { useSync } from '../sync/SyncContext'

interface AskAiState {
  ask: AskAi
  /** The server has no AI connection, as far as its last answer says. */
  isOff: boolean
}

/** Asks the server for the account on screen. `onAccountChanged` has to stay the same function. */
export function useAskAi(email: string, onAccountChanged: () => void): AskAiState {
  const { forceSync } = useSync()
  const [isOff, setIsOff] = useState(false)

  const ask = useCallback<AskAi>(
    async (call) => {
      const isCurrent = (): boolean => {
        if (isSignedInAs(email)) return true
        onAccountChanged()
        return false
      }
      if (!isCurrent()) return null
      const result = await call()
      if (!isCurrent()) return null
      if (!result.success && result.code === AI_OFF) {
        setIsOff(true)
        return null
      }
      if (result.success) setIsOff(false)
      else if (result.status === 401) void forceSync()
      return result
    },
    [email, forceSync, onAccountChanged],
  )

  return { ask, isOff }
}
