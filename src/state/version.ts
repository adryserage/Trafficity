import { inTauri } from './files'

/** Public repository where desktop releases are published. */
const RELEASES_REPO = 'adryserage/Trafficity'
const LATEST_RELEASE_API = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`
/** Release pages the desktop app may open; must match the `opener:allow-open-url` scope in `src-tauri/capabilities/default.json`. */
export const RELEASES_PAGE = `https://github.com/${RELEASES_REPO}/releases/`
const CHECK_TIMEOUT_MS = 5000

export type UpdateStatus = { kind: 'latest' } | { kind: 'newer'; version: string; url: string } | { kind: 'unknown' }

/** Parses `MAJOR.MINOR.PATCH` with an optional leading `v`. Returns null for anything else. */
export function parseVersion(text: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer. Null when either is not a version. */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return null
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  return 0
}

/** Version of the running app: the installed one on the desktop, the build one in the browser. */
export async function appVersion(): Promise<string> {
  if (!inTauri()) return __APP_VERSION__
  const { getVersion } = await import('@tauri-apps/api/app')
  return getVersion()
}

/**
 * Asks GitHub for the latest published release and compares it with `current`.
 * No release yet (404) counts as up to date; any other failure, including a timeout, gives `unknown`. Never throws.
 */
export async function checkForUpdate(current: string, fetchFn: typeof fetch = fetch, timeoutMs = CHECK_TIMEOUT_MS): Promise<UpdateStatus> {
  try {
    const response = await fetchFn(LATEST_RELEASE_API, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(timeoutMs) })
    if (response.status === 404) return { kind: 'latest' }
    if (!response.ok) return { kind: 'unknown' }
    const release = (await response.json()) as { tag_name?: unknown }
    if (typeof release.tag_name !== 'string') return { kind: 'unknown' }
    const order = compareVersions(release.tag_name, current)
    if (order === null) return { kind: 'unknown' }
    if (order <= 0) return { kind: 'latest' }
    // Built from the validated tag, never from the reply's html_url: only a release page of the public repository can be opened.
    const tag = release.tag_name.trim()
    return { kind: 'newer', version: tag.replace(/^v/, ''), url: `${RELEASES_PAGE}tag/${tag}` }
  } catch {
    return { kind: 'unknown' }
  }
}

/** Opens a release page in the system browser. */
export async function openReleasePage(url: string): Promise<void> {
  const { openUrl } = await import('@tauri-apps/plugin-opener')
  await openUrl(url)
}
