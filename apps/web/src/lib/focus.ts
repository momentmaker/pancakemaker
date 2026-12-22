// For when the focused control left the page, which would leave focus on the body.
export function focusHeadingIfLost(): void {
  if (document.activeElement && document.activeElement !== document.body) return
  const heading = document.querySelector('h1')
  if (!heading) return
  heading.tabIndex = -1
  heading.focus({ preventScroll: true })
}
