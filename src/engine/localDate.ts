// Date on the user's computer, YYYY-MM-DD. toISOString would give the UTC date, a day ahead in Quebec after 19 h.
export function localDate(d: Date): string {
  const pad = (n: number, w: number) => String(n).padStart(w, '0')
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`
}

// Local date of a stored import instant (ISO 8601 UTC). A bare YYYY-MM-DD or an unreadable value keeps its first 10 characters.
export function localDateOf(iso: string): string {
  const d = new Date(iso)
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(d.getTime()) ? iso.slice(0, 10) : localDate(d)
}
