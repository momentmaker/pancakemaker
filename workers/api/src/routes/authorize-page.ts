import type { ConsentDescription } from '@cloudflare/workers-oauth-provider'
import { html, raw } from 'hono/html'
import type { AiAccess } from '../ai/connections.js'

type Html = ReturnType<typeof html>

export interface PageMessage {
  kind: 'error' | 'info'
  text: string
}

export interface ConsentForm {
  details: ConsentDescription
  name: string
  handle: string
  query: string
  email: string
  access: AiAccess
  canEmailCode: boolean
  message?: PageMessage
}

const STYLES = raw(`
:root {
  color-scheme: dark;
  --page: #0a0a0f;
  --card: #1a1a2e;
  --line: #2a2a4a;
  --text: #e8e8f0;
  --quiet: #a3a3c2;
  --field-line: #8888aa;
  --cyan: #00ffcc;
  --amber: #fbbf24;
  --red: #f87171;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 24px 16px;
  background: var(--page);
  color: var(--text);
  font: 16px/1.5 Inter, ui-sans-serif, system-ui, sans-serif;
  overflow-wrap: anywhere;
}
main {
  max-width: 480px;
  margin: 0 auto;
  padding: 24px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 8px;
}
p { margin: 12px 0 0; }
.brand {
  margin: 0 0 16px;
  color: var(--cyan);
  font: 700 16px/1.5 'JetBrains Mono', ui-monospace, monospace;
}
h1 { margin: 0; font-size: 24px; line-height: 1.3; }
.quiet { color: var(--quiet); font-size: 14px; }
.warning { color: var(--amber); }
.message { padding: 12px; border: 1px solid; border-radius: 6px; background: var(--page); }
.error { color: var(--red); }
.info { color: var(--cyan); }
fieldset { min-width: 0; margin: 24px 0 0; padding: 0; border: 0; }
legend { padding: 0; font-weight: 600; }
.choice {
  display: flex;
  gap: 12px;
  margin-top: 8px;
  padding: 12px;
  background: var(--page);
  border: 1px solid var(--line);
  border-radius: 6px;
  cursor: pointer;
}
.choice:has(:checked) { border-color: var(--cyan); }
.choice input { flex: none; width: 20px; height: 20px; margin: 2px 0 0; accent-color: var(--cyan); }
.choice strong, .choice .quiet { display: block; }
.field { margin-top: 20px; }
.field label { display: block; margin-bottom: 6px; font-weight: 600; }
.field input {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  background: var(--page);
  color: var(--text);
  border: 1px solid var(--field-line);
  border-radius: 6px;
  font: inherit;
}
.field .code { font-family: 'JetBrains Mono', ui-monospace, monospace; letter-spacing: 4px; }
.field p { margin-top: 6px; }
.actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
button {
  flex: 1 1 140px;
  min-height: 44px;
  padding: 8px 16px;
  border: 1px solid var(--field-line);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
button:hover { border-color: var(--cyan); }
.primary { background: var(--cyan); border-color: var(--cyan); color: var(--page); font-weight: 600; }
.wide { flex-basis: 100%; }
:focus-visible { outline: 3px solid var(--cyan); outline-offset: 3px; }
`)

// A form works only once, so a double click must not send it again. The button stays enabled,
// because the browser leaves the choice of a disabled one out. After five seconds the form can
// be sent again, in case the page was stopped on its way.
const SEND_ONCE = raw(`
(() => {
  let sentAt = -Infinity
  document.querySelector('form').addEventListener('submit', (event) => {
    if (event.timeStamp - sentAt < 5000) event.preventDefault()
    else sentAt = event.timeStamp
  })
  addEventListener('pageshow', (event) => {
    if (event.persisted) sentAt = -Infinity
  })
})()
`)

const layout = (title: string, nonce: string, content: Html): Html =>
  html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        <style nonce="${nonce}">
          ${STYLES}
        </style>
      </head>
      <body>
        <main>
          <p class="brand">pancakemaker</p>
          ${content}
        </main>
      </body>
    </html>`

const choice = (
  value: AiAccess,
  label: string,
  description: string,
  selected: AiAccess,
): Html => html`
  <label class="choice">
    <input
      type="radio"
      name="access"
      value="${value}"
      ${value === selected ? raw('checked') : ''}
    />
    <span><strong>${label}</strong> <span class="quiet">${description}</span></span>
  </label>
`

export function consentPage(form: ConsentForm, nonce: string): Html {
  const { details, message } = form
  return layout(
    `Connect ${form.name} to Pancakemaker?`,
    nonce,
    html`
      <h1>Connect <bdi>${form.name}</bdi> to Pancakemaker?</h1>
      ${message &&
      html`<p
        class="message ${message.kind}"
        role="${message.kind === 'error' ? 'alert' : 'status'}"
      >
        ${message.text}
      </p>`}
      ${details.clientDomain
        ? html`<p>Verified as <strong>${details.clientDomain}</strong>.</p>`
        : html`<p class="warning">
            This name isn’t verified. Go on only if you just started connecting an AI app yourself.
          </p>`}
      ${details.redirectIsLoopback
        ? html`<p>Access will be sent to an app on this computer.</p>
            ${details.clientDomain &&
            html`<p class="warning">
              Go on only if you just started connecting an AI app yourself.
            </p>`}`
        : html`<p>Access will be sent to <strong>${details.redirectHost}</strong>.</p>`}
      <p>It, and the company that runs it, will be able to see your expenses and receipts.</p>
      <form method="post" action="/authorize">
        <input type="hidden" name="handle" value="${form.handle}" />
        <input type="hidden" name="query" value="${form.query}" />
        <fieldset>
          <legend>What can it do?</legend>
          ${choice('read', 'Read only', 'See your expenses, totals and receipts.', form.access)}
          ${choice(
            'edit',
            'Read and edit',
            'Also add, change and delete them. You can undo its changes.',
            form.access,
          )}
        </fieldset>
        <div class="field">
          <label for="email">Your Pancakemaker email</label>
          <input
            id="email"
            name="email"
            type="email"
            autocomplete="email"
            required
            value="${form.email}"
          />
        </div>
        <div class="field">
          <label for="code">Sign-in code</label>
          <input
            id="code"
            name="code"
            class="code"
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            aria-describedby="code-help"
            required
          />
          <p id="code-help" class="quiet">
            In Pancakemaker, open Settings, then AI connection, and choose Show a sign-in code.
          </p>
        </div>
        <div class="actions">
          <button class="primary" name="decision" value="connect">Connect</button>
          <button name="decision" value="cancel" formnovalidate>Cancel</button>
          ${form.canEmailCode &&
          html`<button class="wide" name="decision" value="email" formnovalidate>
            Email me a code
          </button>`}
        </div>
      </form>
      <script nonce="${nonce}">
        ${SEND_ONCE}
      </script>
    `,
  )
}

export function noticePage(heading: string, text: string, nonce: string): Html {
  return layout(
    heading,
    nonce,
    html`<h1>${heading}</h1>
      <p role="alert">${text}</p>`,
  )
}
