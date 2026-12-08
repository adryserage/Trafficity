/**
 * The text of whatever was thrown: an `Error` gives its message, anything else (Tauri rejects with strings) is converted.
 * Never throws, so that a `catch` block keeps an error to show.
 */
export function messageOf(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error)
  } catch {
    return 'erreur sans message lisible'
  }
}
