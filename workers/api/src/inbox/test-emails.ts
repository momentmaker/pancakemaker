export interface TestPart {
  headers: string[]
  body: string | Uint8Array
}

export const PROVEN =
  'Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.com header.s=s1 ' +
  'header.b=abc; dmarc=pass header.from=example.com policy.dmarc=none; ' +
  'spf=pass smtp.mailfrom=a@example.com'

const EOL = '\r\n'

let groups = 0

const wrapped = (base64: string): string => base64.replace(/.{76}/g, `$&${EOL}`)

function render({ headers, body }: TestPart): string {
  if (typeof body === 'string') return [...headers, '', body].join(EOL)
  const encoded = wrapped(Buffer.from(body).toString('base64'))
  return [...headers, 'Content-Transfer-Encoding: base64', '', encoded].join(EOL)
}

/** Parts in one multipart group, such as "mixed", "related" or "alternative". */
export function group(kind: string, ...parts: TestPart[]): TestPart {
  const boundary = `group-${++groups}`
  return {
    headers: [`Content-Type: multipart/${kind}; boundary="${boundary}"`],
    body: [...parts.map((part) => `--${boundary}${EOL}${render(part)}`), `--${boundary}--`].join(
      EOL,
    ),
  }
}

const NOTHING: TestPart = { headers: [], body: '' }

export function rawEmail(headers: string[], content: TestPart = NOTHING): Uint8Array {
  return new TextEncoder().encode(
    render({ ...content, headers: [...headers, 'MIME-Version: 1.0', ...content.headers] }),
  )
}

export const plain = (text: string): TestPart => ({
  headers: ['Content-Type: text/plain; charset=utf-8'],
  body: text,
})

export const html = (text: string): TestPart => ({
  headers: ['Content-Type: text/html; charset=utf-8'],
  body: text,
})

export const attached = (
  name: string,
  type: string,
  bytes: Uint8Array,
  ...headers: string[]
): TestPart => ({
  headers: [
    `Content-Type: ${type}; name="${name}"`,
    `Content-Disposition: attachment; filename="${name}"`,
    ...headers,
  ],
  body: bytes,
})

export const inline = (
  name: string,
  type: string,
  bytes: Uint8Array,
  ...headers: string[]
): TestPart => ({
  headers: [
    `Content-Type: ${type}; name="${name}"`,
    `Content-Disposition: inline; filename="${name}"`,
    ...headers,
  ],
  body: bytes,
})
