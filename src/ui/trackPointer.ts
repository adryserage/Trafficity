import type { LngLat, Map as MapLibreMap, Point } from 'maplibre-gl'

export interface Pointed {
  point: Point
  lngLat: LngLat
}

/**
 * Tells what the pointer is over: a place of the map, or null once it leaves. The map can also move under a still
 * pointer (keyboard, zoom buttons, flight to a sector): nothing is pointed at during the move, and the place is read again at its end.
 */
export function trackPointer(map: Pick<MapLibreMap, 'on' | 'unproject' | 'isMoving'>, update: (at: Pointed | null) => void) {
  let pointer: Point | null = null
  map.on('mousemove', (e) => {
    pointer = e.point
    if (!map.isMoving()) update(e)
  })
  // The mouse left, or a finger took over: a finger leaves no pointer behind once it is lifted.
  for (const gone of ['mouseout', 'touchstart'] as const)
    map.on(gone, () => {
      pointer = null
      update(null)
    })
  map.on('movestart', () => update(null))
  map.on('moveend', () => {
    if (pointer) update({ point: pointer, lngLat: map.unproject(pointer) })
  })
}
