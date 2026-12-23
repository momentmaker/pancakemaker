import { apiRequest, type ApiResult } from './api-client.js'

export interface AiConnection {
  id: string
  client_name: string
  redirect_host: string
  access: 'read' | 'edit'
  created_at: string
  last_used_at: string | null
}

export interface AiConnections {
  address: string
  connections: AiConnection[]
}

export const AI_OFF = 'ai_off'

export function getAiConnections(): Promise<ApiResult<AiConnections>> {
  return apiRequest<AiConnections>('/ai/connections')
}

export function disconnectAi(id: string): Promise<ApiResult<{ ok: true }>> {
  return apiRequest(`/ai/connections/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
