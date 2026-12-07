import type { Tool } from '../state/store'
import { tileKey, type Tile } from '../state/tiles'

/** What a click on a cell of the grid does. */
export type TileClickResult =
  /** In the sector or group under study: the tool in use acts. */
  | { kind: 'inside' }
  /** Click on another imported sector: it becomes the one under study. */
  | { kind: 'activate'; sectorId: string }
  /** Ctrl or Cmd + click, with groups on: adds the sector to the group, or takes it out. */
  | { kind: 'toggle'; sectorId: string }
  /** Cell not imported: offered for import. */
  | { kind: 'pick'; tile: Tile }
  /** Outside while a drawing tool is in use: a click there must not switch sectors. */
  | { kind: 'ignore' }

export function tileClick({
  tile,
  modifier,
  tool,
  enabled,
  activeTiles,
  sectorAt,
}: {
  tile: Tile
  /** Ctrl, or Cmd on macOS, is held. */
  modifier: boolean
  tool: Tool
  /** Groups of sectors are on. */
  enabled: boolean
  /** Cells of the sector or group under study. */
  activeTiles: readonly Tile[]
  /** Id of the imported sector of a cell, or null. */
  sectorAt: (tile: Tile) => string | null
}): TileClickResult {
  const grouping = modifier && enabled && tool === 'select'
  if (activeTiles.some((t) => tileKey(t) === tileKey(tile))) {
    // A cell leaves a group by Ctrl + click on it. A sector alone has nothing to leave.
    const member = grouping && activeTiles.length > 1 ? sectorAt(tile) : null
    return member === null ? { kind: 'inside' } : { kind: 'toggle', sectorId: member }
  }
  if (tool !== 'select') return { kind: 'ignore' }
  const sectorId = sectorAt(tile)
  if (sectorId === null) return { kind: 'pick', tile }
  return { kind: grouping ? 'toggle' : 'activate', sectorId }
}
