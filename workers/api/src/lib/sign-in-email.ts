import { createAuthToken, MAX_UNUSED_EMAILED, TOKEN_EXPIRY_MINUTES } from './auth-code.js'
import { sendEmail } from './resend.js'

export const TOO_MANY_CODES =
  'Too many sign-in codes requested. Open the link in your latest email, or try again in 15 minutes.'

interface SignInSender {
  apiKey: string
  from: string
  appUrl: string
}

/** Returns false, and sends nothing, when the address already has too many unused codes. */
export async function emailSignInCode(
  db: D1Database,
  sender: SignInSender,
  email: string,
): Promise<boolean> {
  const created = await createAuthToken(
    db,
    email,
    TOKEN_EXPIRY_MINUTES,
    MAX_UNUSED_EMAILED,
    ({ token, code }) =>
      sendEmail({
        apiKey: sender.apiKey,
        from: sender.from,
        to: email,
        subject: 'Sign in to Pancakemaker',
        html: `
        <div style="font-family: monospace; background: #0a0a0f; color: #e8e8f0; padding: 40px; text-align: center;">
          <h1 style="color: #00ffcc;">Pancakemaker</h1>
          <p>Click below to sign in:</p>
          <a href="${sender.appUrl}/auth/verify?token=${token}" style="display: inline-block; margin: 20px 0; padding: 12px 32px; background: #00ffcc; color: #0a0a0f; text-decoration: none; border-radius: 6px; font-weight: bold;">
            Sign In
          </a>
          <div style="margin: 24px 0; padding: 16px; background: #12121a; border-radius: 8px;">
            <p style="color: #8888aa; font-size: 12px; margin: 0 0 8px 0;">Or enter this code in the app:</p>
            <p style="font-size: 32px; letter-spacing: 8px; font-weight: bold; color: #00ffcc; margin: 0;">${code}</p>
          </div>
          <p style="color: #8888aa; font-size: 12px;">This link expires in ${TOKEN_EXPIRY_MINUTES} minutes.</p>
        </div>
      `,
      }),
  )
  return created !== null
}
