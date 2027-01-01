import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, MapMouseEvent } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useRef, useState } from 'react'
import { MAP_STYLE_URL } from '../config'
import { nextRef, signalInternalSegments, type ScenarioNetwork } from '../engine/graph'
import { streetsKey } from '../engine/simulate'
import { DEFAULT_CYCLE_S, DEFAULT_MAIN_GREEN, type LngLat } from '../engine/types'
import { simulationClient } from '../sim/client'
import { toggleGroupTile } from '../state/actions'
import { groupsEnabled, groupTiles } from '../state/group'
import { activeRun, activeSector, scenarioNetwork, useStore, type Anchor, type RoadDraft, type Selection } from '../state/store'
import { gridLines, tileAt, tileKey, tilePolygon } from '../state/tiles'
import { applyTraffic, arrowFilter, bikeOpacity, buildingColorExpression, CLOSE_ZOOM, colorExpression, curbOffsetM, metersExpression, offsetExpression, PATH_COLOR, pxPerMeter, roadGeometry, widthExpression, type RoadLayers } from './roadLayer'
import { SIGNAL_SOURCE, escapeHtml } from './format'
import { approachPoint, controlHandles, NODE_REACH_PX, nodeUnder, shownSignals, stopOnApproach } from './controlHandles'
import { framePadding, leavesFreeZone, mapPanels, MIN_ZONE_SHARE, underPanel } from './framePadding'
import { crossingFeatures } from './crossingLayer'
import { CROSSING_COLORS, CROSSINGS_MIN_ZOOM, INK, MARKING, MARKING_INK, SIGNAL_COLORS } from './pointLayers'
import { roadTip } from './roadTip'
import { siteQuality, siteTipHtml } from './siteQuality'
import { addVehicleIcons } from './vehicleIcons'
import { ALL_SOURCES, maskCells, SECTOR_SOURCES, sectorOutlines } from './mapSources'
import { tileClick } from './tileClick'
import { trackPointer, type Pointed } from './trackPointer'
import { VehicleFleet } from './vehicles'

// MapLibre finds its worker next to its own entry file, which `vite build` does not copy: point it at the emitted asset.
maplibregl.setWorkerUrl(maplibreWorkerUrl)

/** MapLibre's own labels, in French. `Map.Title` names the canvas, which takes the focus: it says how to use the map without a mouse. */
const LOCALE = {
  'Map.Title': 'Carte. Flèches pour la déplacer, Maj et flèches pour de petits pas, plus et moins pour zoomer, Entrée ou Espace pour choisir ce qui est sous la mire, au centre.',
  'NavigationControl.ZoomIn': 'Zoom avant',
  'NavigationControl.ZoomOut': 'Zoom arrière',
  'AttributionControl.ToggleAttribution': 'Afficher ou masquer les sources de la carte',
  'Popup.Close': 'Fermer',
}

/** Shift and an arrow move the map by this many pixels, to aim; the arrow alone moves it by 100. */
const FINE_STEP_PX = 10
const FINE_STEPS: Record<string, [number, number]> = { ArrowLeft: [-FINE_STEP_PX, 0], ArrowRight: [FINE_STEP_PX, 0], ArrowUp: [0, -FINE_STEP_PX], ArrowDown: [0, FINE_STEP_PX] }

const MONTREAL: [number, number] = [-73.5794, 45.5236]
/** Upper bound on animated vehicles; below it, the count follows the simulated traffic of the hour. */
const VEHICLES_MAX = 1500

const empty = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] })
const source = (map: maplibregl.Map, id: string) => map.getSource(id) as GeoJSONSource | undefined

const selectedSegment = (selection: Selection) => (selection?.kind === 'segment' ? selection.id : null)

export function MapView() {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const roads = useRef<RoadLayers | null>(null)
  const fleet = useRef<VehicleFleet | null>(null)
  const clockRef = useRef<HTMLOutputElement>(null)
  const controlFeatures = useRef<GeoJSON.Feature<GeoJSON.Point>[]>([])
  /** Street under the pointer, by its number in the scenario network. */
  const hovered = useRef<number | null>(null)
  const [noWebGL, setNoWebGL] = useState(false)
  /** The last answer gave the fleet no paths: unreadable, or of other streets. Without them, the lights and the clock would show made-up values. */
  const [noPaths, setNoPaths] = useState(false)

  const sector = useStore(activeSector)
  const sectors = useStore((s) => s.sectors)
  const run = useStore(activeRun)
  /** The calculation of the streets shown failed: no other result is on its way. */
  const runFailed = run.error !== null && !run.running && !run.error.startsWith('Immeubles')
  const hour = useStore((s) => s.hour)
  const confidenceRule = useStore((s) => s.params.countConfidence)
  const view = useStore((s) => s.view)
  const truckPce = useStore((s) => s.params.truckPce)
  const selection = useStore((s) => s.selection)
  const showCrossings = useStore((s) => s.showCrossings)
  const pendingNode = useStore((s) => s.pendingNode)
  const pickedTile = useStore((s) => s.pickedTile)
  const playing = useStore((s) => s.playing)
  const mapReady = useStore((s) => s.mapReady)
  const drawing = useStore((s) => s.draft !== null)
  const tool = useStore((s) => s.tool)

  const net: ScenarioNetwork | null = sector && scenarioNetwork(sector)

  useEffect(() => {
    let map: maplibregl.Map
    try {
      map = new maplibregl.Map({ container: container.current!, style: MAP_STYLE_URL, center: MONTREAL, zoom: 13, attributionControl: { compact: false }, locale: LOCALE })
    } catch (error) {
      if (!(error instanceof maplibregl.GPUInitializationError)) throw error
      // Uncaught, it would empty the whole page. Search engines are in this case: Googlebot has no WebGL.
      setNoWebGL(true)
      return
    }
    mapRef.current = map
    if (import.meta.env.DEV) Object.assign(window, { __trafficityMap: map })
    // Shift and the arrows would turn the map, with no compass to set it straight: they aim instead (see `onKey`).
    map.keyboard.disableRotation()
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    // En haut à droite, sous le zoom : en bas, l'échelle passait sur la frise des heures.
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'top-right')
    const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 12, maxWidth: '320px' })

    const hover = (seg: number | null) => {
      if (seg === hovered.current) return
      hovered.current = seg
      map.setFilter('arrows', arrowFilter(seg, selectedSegment(useStore.getState().selection)))
    }

    let loaded = false
    map.on('load', () => {
      for (const id of ALL_SOURCES) map.addSource(id, { type: 'geojson', data: empty() })
      // Inside the active sector or group the base map is hidden: only what the model holds is drawn, so a deleted street or building is gone.
      map.addLayer({ id: 'mask', type: 'fill', source: 'mask', paint: { 'fill-color': '#f2f3f0' } })
      map.addLayer({ id: 'grid', type: 'line', source: 'grid', minzoom: 11, paint: { 'line-color': INK, 'line-opacity': 0.18, 'line-width': 1 } })
      map.addLayer({ id: 'sectors-fill', type: 'fill', source: 'sectors', paint: { 'fill-color': INK, 'fill-opacity': ['case', ['get', 'active'], 0, 0.06] } })
      map.addLayer({ id: 'sectors', type: 'line', source: 'sectors', paint: { 'line-color': INK, 'line-width': ['case', ['get', 'active'], 2.5, 1.5] } })
      map.addLayer({ id: 'picked', type: 'line', source: 'picked', paint: { 'line-color': MARKING_INK, 'line-width': 3, 'line-dasharray': [2, 1] } })
      map.addLayer({
        id: 'buildings',
        type: 'fill',
        source: 'buildings',
        paint: {
          'fill-color': buildingColorExpression(),
          'fill-outline-color': ['case', ['get', 'selected'], INK, 'rgba(30,42,48,0.25)'],
        },
      })
      const lat = MONTREAL[1]
      map.addLayer({
        id: 'roads-selected',
        type: 'line',
        source: 'roads',
        filter: ['==', ['get', 'seg'], -1],
        paint: { 'line-color': MARKING, 'line-width': widthExpression(7), 'line-offset': offsetExpression() },
      })
      // City zoom: one coloured line per direction, width by traffic.
      map.addLayer({
        id: 'roads',
        type: 'line',
        source: 'roads',
        maxzoom: CLOSE_ZOOM,
        layout: { 'line-join': 'round', 'line-sort-key': ['get', 'rank'] },
        paint: { 'line-color': colorExpression('car'), 'line-width': widthExpression(), 'line-offset': offsetExpression() },
      })
      // Close zoom: asphalt at its real width, tinted by traffic, with lane markings.
      map.addLayer({
        id: 'asphalt',
        type: 'line',
        source: 'surface',
        minzoom: CLOSE_ZOOM,
        layout: { 'line-join': 'round', 'line-cap': 'butt', 'line-sort-key': ['get', 'rank'] },
        paint: { 'line-color': ['case', ['get', 'path'], PATH_COLOR, '#6f7a80'], 'line-width': metersExpression('widthM', lat) },
      })
      map.addLayer({
        id: 'roads-real',
        type: 'line',
        source: 'surface',
        minzoom: CLOSE_ZOOM,
        layout: { 'line-join': 'round', 'line-sort-key': ['get', 'rank'] },
        paint: { 'line-color': colorExpression('car'), 'line-opacity': 0.45, 'line-width': metersExpression('widthM', lat) },
      })
      map.addLayer({
        id: 'bike-bands',
        type: 'line',
        source: 'bikeBands',
        minzoom: CLOSE_ZOOM,
        paint: {
          'line-color': '#2a9d8f',
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14, 1.6 * pxPerMeter(14, lat), 22, 1.6 * pxPerMeter(22, lat)],
          'line-dasharray': ['case', ['==', ['get', 'bike'], 'lane'], ['literal', [3, 1]], ['literal', [1, 0]]],
        },
      })
      map.addLayer({
        id: 'markings',
        type: 'line',
        source: 'markings',
        minzoom: CLOSE_ZOOM,
        paint: {
          'line-color': ['match', ['get', 'kind'], 'center', '#f2c94c', '#ffffff'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 16.5, 1, 19, 2],
          'line-dasharray': ['match', ['get', 'kind'], 'center', ['literal', [1, 0]], ['literal', [3, 3]]],
        },
      })
      map.addLayer({
        id: 'roads-closed',
        type: 'symbol',
        source: 'roads',
        filter: ['!', ['get', 'open']],
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 24, 'icon-image': 'tc-closed-mark', 'icon-allow-overlap': true, 'icon-size': 0.7 },
      })
      addVehicleIcons(map)
      map.addLayer({
        id: 'bike-infra',
        type: 'line',
        source: 'roads',
        maxzoom: CLOSE_ZOOM,
        filter: ['all', ['in', ['get', 'bike'], ['literal', ['lane', 'track']]], ['==', ['%', ['get', 'slot'], 2], 0]],
        paint: {
          'line-color': '#0b7a6a',
          'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1, 16, 2],
          'line-offset': ['interpolate', ['linear'], ['zoom'], 14, 4, 16.5, 9],
          'line-dasharray': ['case', ['==', ['get', 'bike'], 'lane'], ['literal', [2, 1.5]], ['literal', [1, 0]]],
        },
      })
      map.addLayer({
        id: 'bike-marks',
        type: 'symbol',
        source: 'bikeBands',
        minzoom: 17,
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 160, 'icon-image': 'tc-bike-mark', 'icon-size': 0.6, 'icon-allow-overlap': true },
      })
      // Direction of travel: at city zoom, dark arrows on the street hovered or selected only; at close zoom, a white arrow painted in each lane.
      map.addLayer({
        id: 'arrows',
        type: 'symbol',
        source: 'arrows',
        minzoom: 14,
        maxzoom: CLOSE_ZOOM,
        filter: arrowFilter(null, null),
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 80,
          'icon-image': 'tc-arrow',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 14, 0.55, 16.5, 0.85],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      })
      map.addLayer({
        id: 'arrows-paint',
        type: 'symbol',
        source: 'arrows',
        minzoom: CLOSE_ZOOM,
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 160,
          'icon-image': 'tc-arrow-paint',
          'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 16.5, 0.32 * pxPerMeter(16.5, lat), 22, 0.32 * pxPerMeter(22, lat)],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      })
      map.addLayer({
        id: 'street-names',
        type: 'symbol',
        source: 'roads',
        minzoom: 15,
        filter: ['!=', ['get', 'name'], ''],
        layout: {
          'symbol-placement': 'line',
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 12,
          'symbol-spacing': 300,
        },
        paint: { 'text-color': '#3b4a51', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.5 },
      })
      map.addLayer({
        id: 'vehicles',
        type: 'symbol',
        source: 'vehicles',
        layout: {
          'icon-image': [
            'match',
            ['get', 'mode'],
            'bike',
            'tc-bike',
            'truck',
            ['case', ['get', 'stopped'], 'tc-truck-stop', 'tc-truck'],
            'bus',
            ['case', ['get', 'stopped'], 'tc-bus-stop', 'tc-bus'],
            ['concat', 'tc-car-', ['to-string', ['get', 'tint']], ['case', ['get', 'stopped'], '-stop', '']],
          ],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          // A car sprite is 30 units long, drawn as 7 m: larger than life so it reads at close zoom.
          'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 14, 0.14, 16, 0.24, 18, 0.24 * pxPerMeter(18, lat), 22, 0.24 * pxPerMeter(22, lat)],
          'symbol-sort-key': ['match', ['get', 'mode'], 'bus', 3, 'truck', 2, 'car', 1, 0],
        },
      })
      map.addLayer({
        id: 'controls',
        type: 'symbol',
        source: 'controls',
        minzoom: 15,
        layout: {
          'icon-image': ['match', ['get', 'kind'], 'stop', 'tc-stop-sign', 'yield', 'tc-yield-sign', 'ban', 'tc-no-turn', ['case', ['get', 'green'], 'tc-light-green', 'tc-light-red']],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 15, 0.5, 17, 0.8, 19, 1.2],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      })
      map.addLayer({
        id: 'signals',
        type: 'circle',
        source: 'signals',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 3, 17, 7],
          'circle-color': ['case', ['get', 'selected'], MARKING, SIGNAL_COLORS.fill],
          'circle-stroke-color': SIGNAL_COLORS.stroke,
          'circle-stroke-width': 2,
        },
      })
      // Crosswalk bars are paint on the street: under the vehicles. A crossing no street carries stays a point.
      map.addLayer(
        {
          id: 'crossings',
          type: 'line',
          source: 'crossings',
          minzoom: CROSSINGS_MIN_ZOOM,
          filter: ['!=', ['geometry-type'], 'Point'],
          layout: { 'line-cap': 'butt' },
          paint: { 'line-color': CROSSING_COLORS.bar, 'line-opacity': ['case', ['get', 'marked'], 1, 0.5], 'line-width': metersExpression('widthM', lat) },
        },
        'vehicles',
      )
      map.addLayer({
        id: 'crossing-points',
        type: 'circle',
        source: 'crossings',
        minzoom: CROSSINGS_MIN_ZOOM,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 3, 18, 6],
          'circle-color': CROSSING_COLORS.bar,
          'circle-stroke-color': CROSSING_COLORS.stroke,
          'circle-stroke-width': 2,
        },
      })
      map.addLayer({
        id: 'sites',
        type: 'circle',
        source: 'sites',
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 4, 17, 8], 'circle-color': '#ffffff', 'circle-stroke-width': 3, 'circle-stroke-color': ['get', 'color'] },
      })
      // Where the stop or signal tool can be clicked: white dots ringed in ink, apart from the count sites (white ringed in colour, larger).
      map.addLayer({
        id: 'control-handles',
        type: 'circle',
        source: 'handles',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 3, 17, 6, 19, 8],
          'circle-color': '#ffffff',
          'circle-stroke-color': INK,
          'circle-stroke-width': 2,
        },
      })
      map.addLayer({
        id: 'pending-line',
        type: 'line',
        source: 'pending',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': INK, 'line-width': 3, 'line-dasharray': [2, 1] },
      })
      map.addLayer({
        id: 'pending',
        type: 'circle',
        source: 'pending',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 8, 'circle-color': MARKING, 'circle-stroke-color': INK, 'circle-stroke-width': 2 },
      })
      loaded = true
      useStore.setState({ mapReady: true })
      updateGrid()
    })

    const updateGrid = () => {
      const b = map.getBounds()
      source(map, 'grid')?.setData(map.getZoom() >= 11 ? gridLines([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]) : empty())
    }
    map.on('moveend', updateGrid)

    const showTip = (e: Pointed, html: string) => tip.setLngLat(e.lngLat).setHTML(html).addTo(map)
    trackPointer(map, (e) => {
      if (!loaded) return
      const hit = e && map.queryRenderedFeatures(e.point, { layers: ['control-handles', 'sites', 'signals', 'controls', 'crossings', 'crossing-points', 'roads', 'roads-real'] })[0]
      map.getCanvas().style.cursor = hit ? 'pointer' : ''
      hover(hit?.layer.id === 'roads' || hit?.layer.id === 'roads-real' ? (hit.properties.seg as number) : null)
      if (!e || !hit) {
        tip.remove()
        return
      }
      if (hit.layer.id === 'control-handles' || hit.layer.id === 'sites' || hit.layer.id === 'signals' || hit.layer.id === 'controls' || hit.layer.id === 'crossings' || hit.layer.id === 'crossing-points') showTip(e, hit.properties.tip as string)
      else showTip(e, roadTip(hit.properties.slot as number))
    })

    /** A click of the mouse, or Enter or Space on the centre of the map: `px` is where, on screen. */
    const clickAt = (px: { x: number; y: number }, lngLat: maplibregl.LngLat, modifier: boolean) => {
      const s = useStore.getState()
      if (!loaded) return
      const current = activeSector(s)
      const point: [number, number] = [lngLat.lng, lngLat.lat]
      const clicked = tileClick({
        tile: tileAt(point[0], point[1]),
        modifier,
        tool: s.tool,
        enabled: groupsEnabled(),
        activeTiles: current ? groupTiles(current) : [],
        sectorAt: (tile) => s.sectors.find((sc) => tileKey(sc.tile) === tileKey(tile))?.id ?? null,
      })
      if (clicked.kind === 'activate') s.set({ activeId: clicked.sectorId, selection: null, pickedTile: null, tool: 'select', pendingNode: null })
      if (clicked.kind === 'pick') s.set({ pickedTile: clicked.tile, selection: null })
      if (clicked.kind === 'toggle') {
        s.set({ pickedTile: null })
        // A refused selection shows its own message.
        void toggleGroupTile(clicked.sectorId)
      }
      if (clicked.kind !== 'inside' || !current) return
      const scenario = scenarioNetwork(current)
      if (s.tool === 'moveNode' && s.pendingNode !== null) {
        s.addEdit({ kind: 'moveNode', node: scenario.nodeRefs[s.pendingNode], lon: point[0], lat: point[1] })
        s.set({ tool: 'select', pendingNode: null, selection: { kind: 'node', id: s.pendingNode } })
        return
      }
      if (s.tool === 'reshape' && s.draft) {
        s.set({ draft: { ...s.draft, via: [...s.draft.via, point] } })
        return
      }
      if (s.tool === 'addStop' || s.tool === 'addSignal') {
        const handle = map.queryRenderedFeatures(
          [
            [px.x - 8, px.y - 8],
            [px.x + 8, px.y + 8],
          ],
          { layers: ['control-handles'] },
        )[0]
        if (handle) {
          const node = handle.properties.node as number
          const ref = scenario.nodeRefs[node]
          if (s.tool === 'addStop') s.addEdit(stopOnApproach(scenario, node, handle.properties.segId as number))
          else s.addEdit({ kind: 'signal', node: ref, cycleS: DEFAULT_CYCLE_S, mainGreenShare: DEFAULT_MAIN_GREEN })
          const after = activeSector(useStore.getState())!
          s.set({ tool: 'select', selection: { kind: 'node', id: scenarioNetwork(after).nodeRefs.indexOf(ref) } })
          return
        }
        if (s.tool === 'addStop') return
      }
      const anchor = anchorAt(map, scenario, px, point)
      if (s.tool === 'addRoad') {
        if (!s.draft) s.set({ draft: { start: anchor, via: [] } })
        // Back at its start, or the second click of a double click there: a road of no length, or that the scenario ignores.
        else if (backAtStart(map, s.draft, anchor, px)) return
        else if (anchor.kind === 'free') s.set({ draft: { ...s.draft, via: [...s.draft.via, point] } })
        else finishRoad(anchor)
        return
      }
      if (s.tool === 'addSignal') {
        if (anchor.kind === 'free') return
        const ref = anchor.kind === 'node' ? anchor.ref : nextRef(current.edits)
        if (anchor.kind === 'cut') s.addEdit({ kind: 'node', ref, lon: point[0], lat: point[1], onSeg: anchor.segRef })
        s.addEdit({ kind: 'signal', node: ref, cycleS: DEFAULT_CYCLE_S, mainGreenShare: DEFAULT_MAIN_GREEN })
        const after = activeSector(useStore.getState())!
        const net = scenarioNetwork(after)
        s.set({ tool: 'select', selection: { kind: 'node', id: net.nodeRefs.indexOf(ref) } })
        return
      }
      if (anchor.kind === 'node') {
        s.set({ selection: { kind: 'node', id: scenario.nodeRefs.indexOf(anchor.ref) } })
        return
      }
      const box: [[number, number], [number, number]] = [
        [px.x - 6, px.y - 6],
        [px.x + 6, px.y + 6],
      ]
      const hit = map.queryRenderedFeatures(box, { layers: ['signals', 'controls', 'roads', 'roads-real', 'buildings'] })[0]
      if (hit?.layer.id === 'signals' || hit?.layer.id === 'controls') s.set({ selection: { kind: 'node', id: hit.properties.node as number } })
      else if (hit?.layer.id === 'roads' || hit?.layer.id === 'roads-real') s.set({ selection: { kind: 'segment', id: hit.properties.seg as number } })
      else if (hit?.layer.id === 'buildings') s.set({ selection: { kind: 'building', id: hit.properties.id as number } })
      else s.set({ selection: null })
    }
    /** Points of the line in progress before the first click of a double click. */
    let pointsBefore = NaN
    map.on('click', (e: MapMouseEvent) => {
      if (e.originalEvent.detail < 2) pointsBefore = useStore.getState().draft?.via.length ?? NaN
      clickAt(e.point, e.lngLat, e.originalEvent.ctrlKey || e.originalEvent.metaKey)
    })

    // A double click ends the new shape, or the road being drawn at a new dead end.
    map.on('dblclick', (e: MapMouseEvent) => {
      const s = useStore.getState()
      if ((s.tool !== 'addRoad' && s.tool !== 'reshape') || !s.draft) return
      e.preventDefault()
      // The double click also fired two clicks, and the line ends where they are. Ignored, at the start of a road or outside the sector, they added no point and end nothing, however close the points before them are.
      if (s.draft.via.length !== pointsBefore + 2) return
      if (s.tool === 'reshape') {
        // Both clicks added the same point: drop the duplicate.
        finishReshape(s.draft.via.slice(0, -1))
        return
      }
      const via = s.draft.via.slice(0, -2)
      useStore.setState({ draft: { ...s.draft, via } })
      finishRoad({ kind: 'free', at: [e.lngLat.lng, e.lngLat.lat] })
    })

    /** Draws the line in progress up to the pointer, or to the centre of the map for the keyboard. */
    const drawPending = (to: maplibregl.LngLat) => {
      const s = useStore.getState()
      if ((s.tool !== 'addRoad' && s.tool !== 'reshape') || !s.draft || !loaded) return
      const line = [s.draft.start.at, ...s.draft.via, [to.lng, to.lat]]
      source(map, 'pending')?.setData({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: {} },
          { type: 'Feature', geometry: { type: 'Point', coordinates: s.draft.start.at }, properties: {} },
        ],
      })
    }
    map.on('mousemove', (e) => drawPending(e.lngLat))
    map.on('move', () => {
      if (map.getCanvas().matches(':focus-visible')) drawPending(map.getCenter())
    })

    // On the map, Enter and Space click its centre. Anywhere: Escape cancels the tool in use; Enter ends the road or shape being drawn at the last point clicked.
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null
      if (target?.matches('select, textarea, input:not([type=radio], [type=checkbox], [type=range])')) return
      const s = useStore.getState()
      if (target === map.getCanvas()) {
        const step = e.shiftKey ? FINE_STEPS[e.key] : undefined
        if (step) {
          e.preventDefault()
          map.panBy(step, { duration: 0 })
          return
        }
        if (e.key === ' ' || (e.key === 'Enter' && !s.draft)) {
          e.preventDefault()
          // Held down, the key repeats: one press is one click.
          if (e.repeat) return
          const { clientWidth, clientHeight } = map.getCanvas()
          const centre: [number, number] = [clientWidth / 2, clientHeight / 2]
          clickAt({ x: centre[0], y: centre[1] }, map.unproject(centre), e.ctrlKey || e.metaKey)
          return
        }
      }
      if (e.key === 'Escape') {
        if (s.tool !== 'select' || s.draft || s.pickedTile) s.set({ tool: 'select', draft: null, reshapeSeg: null, pendingNode: null, pickedTile: null })
        else s.set({ selection: null })
      } else if (e.key === 'Enter' && s.draft && !target?.closest('button, a, summary, input')) {
        e.preventDefault()
        if (s.tool === 'reshape') finishReshape(s.draft.via)
        else if (s.tool === 'addRoad' && s.draft.via.length > 0) {
          const last = s.draft.via[s.draft.via.length - 1]
          useStore.setState({ draft: { ...s.draft, via: s.draft.via.slice(0, -1) } })
          finishRoad({ kind: 'free', at: last })
        }
      }
    }
    window.addEventListener('keydown', onKey)

    return () => {
      window.removeEventListener('keydown', onKey)
      useStore.setState({ mapReady: false })
      map.remove()
      mapRef.current = null
    }
  }, [])

  // Sector outlines and the tile picked for import.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    source(map, 'sectors')?.setData(sectorOutlines(sectors, sector))
    source(map, 'picked')?.setData(pickedTile ? { type: 'Feature', geometry: tilePolygon(pickedTile), properties: {} } : empty())
    // Only the cells under study have their streets drawn, so only they hide the base map.
    source(map, 'mask')?.setData(maskCells(sector))
  }, [sectors, sector, pickedTile, mapReady])

  // Fly to the sector the user switches to.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !sector) return
    const box = map.getContainer()
    const [w, s, e, n] = sector.network.bbox
    map.fitBounds([w, s, e, n], { padding: framePadding(box.clientWidth, box.clientHeight, mapPanels(box)), duration: 500 })
  }, [sector?.id, mapReady]) // eslint-disable-line react-hooks/exhaustive-deps

  // Streets, buildings and signals of the active sector, with the scenario's edits applied.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    // Segment numbers change with the network. The selection effect below then refreshes the arrows.
    hovered.current = null
    if (!net) {
      // Without these, the animation loop would keep drawing the removed sector's vehicles and signal lights.
      roads.current = null
      fleet.current = null
      controlFeatures.current = []
      for (const id of SECTOR_SOURCES) source(map, id)?.setData(empty())
      return
    }
    roads.current = roadGeometry(net)
    source(map, 'markings')?.setData(roads.current.markings)
    source(map, 'arrows')?.setData(roads.current.arrows)
    source(map, 'bikeBands')?.setData(roads.current.bikeBands)
    fleet.current = new VehicleFleet(net)
    source(map, 'buildings')?.setData({
      type: 'FeatureCollection',
      features: net.buildings.map((b) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [b.ring] }, properties: { id: b.id, kind: b.kind, selected: false } })),
    })
  }, [net, mapReady])

  // Colours and widths for the hour and view.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !roads.current) return
    applyTraffic(roads.current.lines, run.base, run.scenario, hour, view, truckPce)
    applyTraffic(roads.current.surface, run.base, run.scenario, hour, view, truckPce)
    source(map, 'roads')?.setData(roads.current.lines)
    source(map, 'surface')?.setData(roads.current.surface)
    map.setPaintProperty('roads', 'line-color', colorExpression(view))
    map.setPaintProperty('roads-real', 'line-color', colorExpression(view))
  }, [net, run.base, run.scenario, hour, view, truckPce, mapReady])

  // Cycle lanes and tracks step back outside the bike view.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    map.setPaintProperty('bike-infra', 'line-opacity', bikeOpacity(view))
    map.setPaintProperty('bike-bands', 'line-opacity', bikeOpacity(view))
    map.setPaintProperty('bike-marks', 'icon-opacity', bikeOpacity(view))
  }, [view, mapReady])

  // Signs and pedestrian crossings: they depend on the network, not on what is selected.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !net) return
    controlFeatures.current = approachSigns(net)
    source(map, 'controls')?.setData({ type: 'FeatureCollection', features: controlFeatures.current })
  }, [net, mapReady])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !net) return
    source(map, 'crossings')?.setData({ type: 'FeatureCollection', features: showCrossings ? crossingFeatures(net.crossings, net.segments) : [] })
  }, [net, mapReady, showCrossings])

  // Selection highlights.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    map.setFilter('roads-selected', ['==', ['get', 'seg'], selectedSegment(selection) ?? -1])
    map.setFilter('arrows', arrowFilter(hovered.current, selectedSegment(selection)))
    map.setPaintProperty('buildings', 'fill-outline-color', [
      'case',
      ['==', ['get', 'id'], selection?.kind === 'building' ? selection.id : -1],
      INK,
      'rgba(30,42,48,0.25)',
    ])
    if (!net) return
    source(map, 'signals')?.setData({
      type: 'FeatureCollection',
      features: shownSignals(net).map((sp) => {
        const n = net.nodes[sp.node]
        const green = Math.round(sp.mainGreenShare * 100)
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [n.lon, n.lat] },
          properties: {
            node: sp.node,
            selected: selection?.kind === 'node' && selection.id === sp.node,
            tip: `<strong>Feu de circulation</strong><div>${SIGNAL_SOURCE[sp.source ?? 'osm']}</div><div>Cycle ${sp.cycleS} s, ${green} % du vert à l’axe principal</div><div>Cliquez pour modifier la minuterie.</div>`,
          },
        }
      }),
    })
  }, [selection, net, mapReady])

  // Keeps the selected element in the part of the map left free. Not on `net`: a change must not move the map.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !selection) return
    // The card's column just narrowed the map: MapLibre would only notice a moment later.
    map.resize()
    const coords: LngLat[] =
      (selection.kind === 'segment'
        ? net?.segments[selection.id]?.coords
        : selection.kind === 'node'
          ? net?.nodes[selection.id] && [[net.nodes[selection.id].lon, net.nodes[selection.id].lat]]
          : net?.buildings.find((b) => b.id === selection.id)?.ring) ?? []
    if (coords.length === 0) return
    const box = map.getContainer()
    const panels = mapPanels(box)
    // On a phone the card takes nearly the whole width: moving the map could only hide the element under it.
    if (panels.some((p) => p.card && p.right > box.clientWidth * (1 - MIN_ZONE_SHARE))) return
    const padding = framePadding(box.clientWidth, box.clientHeight, panels)
    const points = coords.map((c) => map.project(c))
    const xs = points.map((p) => p.x)
    const ys = points.map((p) => p.y)
    const onScreen = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
    if (!leavesFreeZone(onScreen, box.clientWidth, box.clientHeight, padding) && !underPanel(onScreen, panels)) return
    const lons = coords.map((c) => c[0])
    const lats = coords.map((c) => c[1])
    // Zooms out if needed, never in; a map turned by the user stays turned.
    map.fitBounds([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)], { padding, maxZoom: map.getZoom(), bearing: map.getBearing(), duration: 500 })
  }, [selection, mapReady]) // eslint-disable-line react-hooks/exhaustive-deps

  // Handles of the stop or signal tool, only while it is on.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const handles = net && (tool === 'addStop' || tool === 'addSignal') ? controlHandles(net, tool) : []
    source(map, 'handles')?.setData({
      type: 'FeatureCollection',
      features: handles.map((h) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: h.at }, properties: {
          node: h.node,
          segId: h.segId ?? -1,
          tip: h.segId === null ? 'Cliquez pour poser un feu à cette intersection.' : `Cliquez pour poser un arrêt sur l’approche par ${escapeHtml(net!.segments[h.segId].name || 'rue sans nom')}.`,
        },
      })),
    })
  }, [net, tool, mapReady])

  // The intersection being moved. The line of a road being drawn (`drawPending`) goes with its draft, whatever ends it.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const n = pendingNode !== null ? net?.nodes[pendingNode] : null
    source(map, 'pending')?.setData(n ? { type: 'Feature', geometry: { type: 'Point', coordinates: [n.lon, n.lat] }, properties: {} } : empty())
  }, [pendingNode, drawing, net, mapReady])

  // A tool works on the map: the keyboard goes there with it.
  useEffect(() => {
    if (tool !== 'select') mapRef.current?.getCanvas().focus()
  }, [tool])

  // Count sites, ringed by how well the model matches them at this hour.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const fits = new Map((run.base?.fits ?? []).map((f) => [f.siteId, f]))
    const now = new Date()
    source(map, 'sites')?.setData({
      type: 'FeatureCollection',
      features: (sector?.sites ?? []).map((site) => {
        const q = siteQuality(site, fits.get(site.id), hour, confidenceRule, now)
        return { type: 'Feature', geometry: { type: 'Point', coordinates: [site.lon, site.lat] }, properties: { color: q.color, tip: siteTipHtml(site, q) } }
      }),
    })
  }, [sector?.sites, run.base, hour, confidenceRule, mapReady])

  // Sampled cars and bikes for the hour.
  useEffect(() => {
    const shown = run.scenario ?? run.base
    if (!shown || !sector || !fleet.current) {
      useStore.setState({ animationFailed: false })
      setNoPaths(false)
      return
    }
    // The result on its way may have its paths.
    if (run.running) useStore.setState({ animationFailed: false })
    let cancelled = false
    const key = `${sector.id}:${run.scenario ? 'scenario' : 'base'}`
    // A stopped worker rejects, and the next one answers null for a calculation it never ran.
    void simulationClient.trips(key, hour, VEHICLES_MAX).catch(() => null).then((sample) => {
      const map = mapRef.current
      if (cancelled || !fleet.current || !map || !net) return
      // The worker may have read the calculation of other streets, as when a change is undone while it runs.
      const readable = sample?.streets === streetsKey(sector)
      if (readable) {
        fleet.current.reset(sample.trips, sample.controls, useStore.getState().idm)
        // Paused, no frame would write the time back.
        if (clockRef.current) clockRef.current.textContent = clockText(hour, fleet.current.clock)
      }
      // An empty fleet rather than none: the next answer can fill it.
      else fleet.current = new VehicleFleet(net)
      source(map, 'vehicles')?.setData(fleet.current.positions())
      setNoPaths(!readable)
      // Paths of other streets are no failure while the result of these ones is awaited.
      useStore.setState({ animationFailed: !sample || (!readable && runFailed) })
    })
    return () => {
      cancelled = true
    }
  }, [run.base, run.scenario, runFailed, hour, sector?.id, net, mapReady]) // eslint-disable-line react-hooks/exhaustive-deps

  // Signal lights follow the clock of the fleet: they leave the map while it has no paths. Signs stay.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    map.setFilter('controls', noPaths ? ['!=', ['get', 'kind'], 'light'] : null)
  }, [noPaths, mapReady])

  useEffect(() => {
    if (!playing) return
    let frame = 0
    let frames = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const map = mapRef.current
      if (fleet.current && map) {
        fleet.current.advance(dt * useStore.getState().speed, useStore.getState().idm)
        if (++frames % 15 === 0 && controlFeatures.current.length) {
          let changed = false
          for (const f of controlFeatures.current) {
            if (f.properties!.kind !== 'light') continue
            const green = fleet.current.green(f.properties!.slot as number, f.properties!.node as number)
            if (green !== f.properties!.green) {
              f.properties!.green = green
              changed = true
            }
          }
          if (changed) source(map, 'controls')?.setData({ type: 'FeatureCollection', features: controlFeatures.current })
        }
        if (clockRef.current) clockRef.current.textContent = clockText(useStore.getState().hour, fleet.current.clock)
        source(map, 'vehicles')?.setData(fleet.current.positions())
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing])

  return (
    <>
      <div ref={container} className="map" role="application" aria-label="Carte : cliquez sur une case pour importer un secteur, puis une rue, une intersection ou un immeuble pour le modifier. Au clavier, tout se choisit au centre de la carte." />
      <div className="map-target" aria-hidden="true" />
      {noWebGL && (
        <div className="map-failed" role="alert">
          <p>La carte ne peut pas s’afficher : votre navigateur n’a pas accès à WebGL2. Activez l’accélération graphique ou essayez un navigateur à jour.</p>
          <a href="https://adryserage.github.io/Trafficity/" target="_blank" rel="noreferrer">
            Voir la présentation de Trafficity
          </a>
        </div>
      )}
      <output ref={clockRef} className="sim-clock" aria-label="Heure simulée" hidden={noPaths} />
    </>
  )
}

/** The simulated time, `seconds` after the start of the hour shown. */
function clockText(hour: number, seconds: number): string {
  const t = Math.floor(seconds)
  return `${(hour + Math.floor(t / 3600)) % 24} h ${String(Math.floor((t % 3600) / 60)).padStart(2, '0')} min ${String(t % 60).padStart(2, '0')} s`
}

/** What a click lands on, for drawing: an intersection within 10 px, a street within 8 px, or empty ground. */
function anchorAt(map: maplibregl.Map, net: ScenarioNetwork, px: { x: number; y: number }, point: LngLat): Anchor {
  const best = nodeUnder(net, (at) => map.project(at), px)
  if (best !== -1) return { kind: 'node', ref: net.nodeRefs[best], at: [net.nodes[best].lon, net.nodes[best].lat] }
  const road = map.queryRenderedFeatures(
    [
      [px.x - 8, px.y - 8],
      [px.x + 8, px.y + 8],
    ],
    { layers: ['roads', 'roads-real'] },
  )[0]
  if (road) return { kind: 'cut', segRef: net.segments[road.properties.seg as number].ref, at: point }
  return { kind: 'free', at: point }
}

/** Whether `end`, clicked at `px`, is where the road being drawn starts: the same intersection, or the same spot with no point in between. */
function backAtStart(map: maplibregl.Map, { start, via }: RoadDraft, end: Anchor, px: { x: number; y: number }): boolean {
  if (start.kind === 'node' && end.kind === 'node') return start.ref === end.ref
  const from = map.project(start.at)
  return via.length === 0 && Math.hypot(from.x - px.x, from.y - px.y) < NODE_REACH_PX
}

/** Saves the new shape of a street. Points clicked from its far end are put back in the street's direction. */
function finishReshape(via: LngLat[]) {
  const s = useStore.getState()
  const sector = activeSector(s)
  if (!sector || s.reshapeSeg === null) return
  const net = scenarioNetwork(sector)
  const sg = net.segments.find((x) => x.ref === s.reshapeSeg)
  if (sg && via.length > 1) {
    const start = sg.coords[0]
    const end = sg.coords[sg.coords.length - 1]
    const d = (p: LngLat, q: LngLat) => Math.hypot(p[0] - q[0], p[1] - q[1])
    if (d(via[0], end) < d(via[0], start)) via = [...via].reverse()
  }
  if (via.length > 0) s.addEdit({ kind: 'reshape', segId: s.reshapeSeg, via })
  useStore.setState({ tool: 'select', draft: null, reshapeSeg: null })
}

/** Turns the drawn road into edits: new intersections or dead ends where needed, then the road itself. */
function finishRoad(end: Anchor) {
  const s = useStore.getState()
  const sector = activeSector(s)
  if (!sector || !s.draft) return
  let ref = nextRef(sector.edits)
  const resolve = (a: Anchor): number => {
    if (a.kind === 'node') return a.ref
    const created = ref
    ref += 2
    s.addEdit({ kind: 'node', ref: created, lon: a.at[0], lat: a.at[1], onSeg: a.kind === 'cut' ? a.segRef : null })
    return created
  }
  const from = resolve(s.draft.start)
  const to = resolve(end)
  const segId = ref
  s.addEdit({ kind: 'add', segId, from, to, via: s.draft.via, roadClass: 'residential', lanes: 1, speedKmh: 40 })
  const after = activeSector(useStore.getState())!
  const net = scenarioNetwork(after)
  const index = net.segments.findIndex((sg) => sg.ref === segId)
  useStore.setState({ draft: null, tool: 'select', selection: index === -1 ? null : { kind: 'segment', id: index } })
}

/**
 * One sign per controlled approach, placed 14 m before the intersection, just off the right curb of the street as drawn:
 * a traffic light, a stop sign, or a no-turn sign where a turn from that street is banned. A street inside a junction
 * whose signals stand on several nodes gets no light: the driver met it on entering.
 */
function approachSigns(net: ScenarioNetwork): GeoJSON.Feature<GeoJSON.Point>[] {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = []
  const signalNodes = new Set(net.signals.map((sp) => sp.node))
  const stopped = new Map(net.stops.map((st) => [st.node, new Set(st.segIds)]))
  const yielding = new Set(net.stops.filter((st) => st.yield).map((st) => st.node))
  const yieldApproaches = new Set(net.stops.flatMap((st) => (st.yieldSegIds ?? []).map((id) => `${st.node}:${id}`)))
  const banned = new Set(net.turnBans.map((b) => `${b.node}:${b.fromSeg}`))
  const internal = signalInternalSegments(net)
  for (const sg of net.segments) {
    if (sg.status !== 'open') continue
    for (const [node, lanes, slot] of [
      [sg.to, sg.lanesForward, sg.id * 2],
      [sg.from, sg.lanesBackward, sg.id * 2 + 1],
    ] as const) {
      if (lanes <= 0) continue
      const name = escapeHtml(sg.name || 'rue sans nom')
      const place = (back: number, margin: number) => approachPoint(net, node, sg, back, curbOffsetM(sg, slot) + margin)
      if (signalNodes.has(node)) {
        if (!internal.has(sg.id)) {
          features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: place(14, 1.5) },
            properties: { kind: 'light', node, slot, green: false, tip: `<strong>Feu</strong><div>Approche par ${name}. Cliquez pour modifier la minuterie.</div>` },
          })
        }
      } else if (stopped.get(node)?.has(sg.id)) {
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: place(12, 1) },
          properties: yielding.has(node) || yieldApproaches.has(`${node}:${sg.id}`)
            ? { kind: 'yield', node, slot, tip: `<strong>Cédez le passage</strong><div>Approche par ${name}. Cliquez pour modifier.</div>` }
            : { kind: 'stop', node, slot, tip: `<strong>Arrêt obligatoire</strong><div>Approche par ${name}. Cliquez pour modifier.</div>` },
        })
      }
      if (banned.has(`${node}:${sg.id}`)) {
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: place(26, 1) },
          properties: { kind: 'ban', node, slot, tip: `<strong>Virage interdit</strong><div>En arrivant par ${name}. Détails dans la fiche de l’intersection.</div>` },
        })
      }
    }
  }
  return features
}
