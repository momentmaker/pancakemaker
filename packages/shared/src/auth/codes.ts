export const AUTH_CODE_LENGTH = 6

const AUTH_CODE_SPACE = 10 ** AUTH_CODE_LENGTH
const UINT32_RANGE = 2 ** 32
const UNBIASED_LIMIT = UINT32_RANGE - (UINT32_RANGE % AUTH_CODE_SPACE)
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function generateAuthCode(): string {
  const buffer = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(buffer)
    if (buffer[0] < UNBIASED_LIMIT) {
      return String(buffer[0] % AUTH_CODE_SPACE).padStart(AUTH_CODE_LENGTH, '0')
    }
  }
}

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email)
}
