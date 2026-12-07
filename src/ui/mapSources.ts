import { groupTiles } from '../state/group'
import type { Sector } from '../state/store'
import { tileKey, tilePolygon, type Tile } from '../state/tiles'

/** Map-level sources: the grid, the sector outlines and the mask follow the project, not the active sector. */
export const MAP_SOURCES = ['mask', 'grid', 'sectors', 'picked'] as const

/** Sources drawn from the active sector. All of them are emptied when no sector is active. */
export const SECTOR_SOURCES = ['buildings', 'roads', 'surface', 'markings', 'arrows', 'bikeBands', 'vehicles', 'controls', 'signals', 'crossings', 'sites', 'handles', 'pending'] as const

/** Every GeoJSON source of the map, added once when it loads. */
export const ALL_SOURCES = [...MAP_SOURCES, ...SECTOR_SOURCES]

const polygons = (tiles: readonly Tile[], properties: (tile: Tile) => GeoJSON.GeoJsonProperties): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: tiles.map((tile) => ({ type: 'Feature', geometry: tilePolygon(tile), properties: properties(tile) })),
})

/** Outline of every imported sector; the cells of the sector or group under study are marked. */
export function sectorOutlines(sectors: readonly Sector[], active: Sector | null): GeoJSON.FeatureCollection {
  const drawn = new Set((active ? groupTiles(active) : []).map(tileKey))
  return polygons(sectors.map((s) => s.tile), (tile) => ({ active: drawn.has(tileKey(tile)) }))
}

/** Cells whose base map is hidden: those whose streets the model draws. */
export const maskCells = (active: Sector | null): GeoJSON.FeatureCollection => polygons(active ? groupTiles(active) : [], () => ({}))
