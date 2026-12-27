/** The canvas MapLibre makes focusable: where the keyboard goes back to when nothing closer is left. */
export const mapCanvas = () => document.querySelector<HTMLElement>('.map canvas')

/** Whether the focused element was removed or disabled, or nothing was focused yet: taking the focus steals it from no one. */
export const focusLost = () => document.activeElement === null || document.activeElement === document.body

/** Focuses the first element that accepts it: one gone from the page, hidden or disabled does not. */
export function focusFirst(...targets: (Element | null | undefined)[]) {
  for (const target of targets) {
    if (!(target instanceof HTMLElement) || target === document.body) continue
    target.focus()
    if (document.activeElement === target) return
  }
}
