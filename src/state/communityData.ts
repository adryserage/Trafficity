import { parseCommunityFiles } from '../engine/communityCounts'
import type { CountSite } from '../engine/types'

// Bundled at build time: the app reads the accepted community counts without any network call.
const files = import.meta.glob(['../../data/communaute/comptages/*.json', '!**/_*.json'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

let sites: CountSite[] | null = null

/** Every accepted community count. Throws, naming the file and the field, when a bundled file is invalid. */
export function communitySites(): CountSite[] {
  sites ??= parseCommunityFiles(files)
  return sites
}
