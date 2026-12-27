import type { Sector } from '../state/store'
import { inQuebec, type Tile } from '../state/tiles'

/** The one action the panel puts forward: import the tile picked, make a first change, then read the report. */
export function nextAction(picked: Tile | null, sector: Pick<Sector, 'edits'> | null): 'import' | 'change' | 'report' | null {
  if (picked && inQuebec(picked)) return 'import'
  if (!sector) return null
  return sector.edits.length === 0 ? 'change' : 'report'
}
