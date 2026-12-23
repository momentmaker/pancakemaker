import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'

export type Bindings = {
  DB: D1Database
  RESEND_API_KEY?: string
  EMAIL_FROM?: string
  JWT_SECRET: string
  APP_URL: string
  ENVIRONMENT: string
  RECEIPTS?: R2Bucket
  ANTHROPIC_API_KEY?: string
  RECEIPT_SCANS_PER_USER_MONTH?: string
  RECEIPT_SCANS_PER_DAY?: string
  RECEIPT_STORAGE_MB?: string
  SIGN_IN_LIMITER?: RateLimit
  OAUTH_PROVIDER?: OAuthHelpers
}

export type Variables = {
  userId: string
}

export type AppEnv = {
  Bindings: Bindings
  Variables: Variables
}
