import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { Sector, SectorGroup } from '../state/store'
import { tileBbox, tileKey, tilePolygon, type Tile } from '../state/tiles'
import { ALL_SOURCES, MAP_SOURCES, maskCells, SECTOR_SOURCES, sectorOutlines } from './mapSources'
import mapView from './MapView.tsx?raw'

describe('sources de la carte', () => {
  it('range chaque source dans un seul groupe, sans doublon', () => {
    expect(new Set(ALL_SOURCES).size).toBe(ALL_SOURCES.length)
    expect(MAP_SOURCES.filter((id) => (SECTOR_SOURCES as readonly string[]).includes(id))).toEqual([])
  })

  it('vide avec le secteur toutes les sources qui ne sont pas de niveau carte', () => {
    for (const id of ALL_SOURCES) if (!(MAP_SOURCES as readonly string[]).includes(id)) expect(SECTOR_SOURCES).toContain(id)
    for (const id of ['controls', 'vehicles', 'handles', 'sites']) expect(SECTOR_SOURCES).toContain(id)
  })

  it('MapView ajoute ses sources depuis ALL_SOURCES et ne lit aucune source hors de cette liste', () => {
    expect([...mapView.matchAll(/addSource\(([^,]+),/g)].map((m) => m[1])).toEqual(['id'])
    expect(mapView).toMatch(/for \(const id of ALL_SOURCES\) map\.addSource/)
    const used = new Set([...mapView.matchAll(/(?:source: |source\(map, )'([A-Za-z]+)'/g)].map((m) => m[1]))
    expect(used.size).toBeGreaterThan(10)
    for (const id of used) expect(ALL_SOURCES).toContain(id)
  })

  it('vide SECTOR_SOURCES, la flotte et les panneaux quand il n’y a plus de secteur actif', () => {
    const branch = mapView.match(/if \(!net\) \{([^}]*)\}/)?.[1] ?? ''
    expect(branch).toContain('for (const id of SECTOR_SOURCES)')
    expect(branch).toContain('fleet.current = null')
    expect(branch).toContain('controlFeatures.current = []')
  })
})

describe('carte d’un groupe', () => {
  // Les trois cases de Terrebonne de l’essai, et une quatrième importée hors du groupe.
  const cells: Tile[] = [{ x: -5738, y: 5086 }, { x: -5737, y: 5086 }, { x: -5738, y: 5085 }]
  const other: Tile = { x: -5739, y: 5086 }
  const sectorOf = (tile: Tile) => ({ id: tileKey(tile), tile }) as Sector
  const groupOf = (tiles: Tile[]) => ({ id: 'groupe', tile: tiles[0], members: tiles.map(tileKey), network: { cells: tiles.map(tileBbox) } }) as unknown as SectorGroup
  const sectors = [...cells, other].map(sectorOf)
  const marked = (active: Sector | null) => sectorOutlines(sectors, active).features.map((f) => f.properties!.active)

  it('groupe actif : masque le fond sur chacune de ses cases et marque leurs contours', () => {
    expect(maskCells(groupOf(cells)).features.map((f) => f.geometry)).toEqual(cells.map(tilePolygon))
    expect(marked(groupOf(cells))).toEqual([true, true, true, false])
  })

  it('groupe défait ou absent : un secteur seul garde sa case, et rien n’est masqué sans secteur', () => {
    expect(maskCells(sectors[3]).features.map((f) => f.geometry)).toEqual([tilePolygon(other)])
    expect(marked(sectors[3])).toEqual([false, false, false, true])
    expect(maskCells(null).features).toEqual([])
    expect(marked(null)).toEqual([false, false, false, false])
  })

  it('propriété : le groupe masque une fois chaque case et marque autant de contours, quel que soit l’ordre', async () => {
    await fc.assert(
      fc.property(fc.shuffledSubarray([...cells, other], { minLength: 2 }), (tiles) => {
        expect(maskCells(groupOf(tiles)).features).toHaveLength(tiles.length)
        expect(marked(groupOf(tiles)).filter(Boolean)).toHaveLength(tiles.length)
      }),
      { numRuns: 100 },
    )
  })

  it('groupe : la carte dessine le réseau fusionné et se cadre sur son rectangle englobant', () => {
    expect(mapView).toMatch(/useStore\(activeSector\)/)
    expect(mapView).toMatch(/applyEdits\(sector\.network, sector\.edits\)/)
    expect(mapView).toMatch(/const \[w, s, e, n\] = sector\.network\.bbox\s+map\.fitBounds/)
    expect(mapView).toMatch(/source\(map, 'mask'\)\?\.setData\(maskCells\(sector\)\)/)
  })
})
