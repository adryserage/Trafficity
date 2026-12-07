import type { Map as MapLibreMap } from 'maplibre-gl'
import { INK } from './pointLayers'
import { CAR_TINTS } from './vehicles'

/** Top-down vehicle sprites drawn once on a canvas, nose up. The map rotates them to the direction of travel. */
const PIXEL_RATIO = 2
const CAR_COLORS = ['#d64541', '#f2a93b', '#4a7bd0', '#eef1f2', '#39454c', '#5fa463']
const GLASS = '#26343b'
const BRAKE = '#ff3b30'
const HEADLIGHT = '#fff4c2'

type Draw = (ctx: CanvasRenderingContext2D) => void

function sprite(width: number, height: number, draw: Draw): ImageData {
  const canvas = document.createElement('canvas')
  canvas.width = width * PIXEL_RATIO
  canvas.height = height * PIXEL_RATIO
  const ctx = canvas.getContext('2d')!
  ctx.scale(PIXEL_RATIO, PIXEL_RATIO)
  draw(ctx)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, stroke?: string) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) {
    ctx.lineWidth = 1
    ctx.strokeStyle = stroke
    ctx.stroke()
  }
}

function car(color: string, braking: boolean): ImageData {
  return sprite(16, 30, (ctx) => {
    roundRect(ctx, 1.5, 1.5, 13, 27, 4.5, color, 'rgba(20,28,32,0.55)')
    roundRect(ctx, 3, 7, 10, 5, 1.5, GLASS)
    roundRect(ctx, 3.5, 20, 9, 3.5, 1.2, GLASS)
    ctx.fillStyle = 'rgba(255,255,255,0.18)'
    ctx.fillRect(4, 12.5, 8, 7)
    ctx.fillStyle = HEADLIGHT
    ctx.fillRect(3, 2, 2.5, 1.5)
    ctx.fillRect(10.5, 2, 2.5, 1.5)
    ctx.fillStyle = braking ? BRAKE : '#8c2a24'
    ctx.fillRect(3, 26.5, 3, 1.5)
    ctx.fillRect(10, 26.5, 3, 1.5)
  })
}

function bus(braking: boolean): ImageData {
  return sprite(18, 58, (ctx) => {
    roundRect(ctx, 1.5, 1.5, 15, 55, 3, '#2a6fb0', 'rgba(20,28,32,0.6)')
    roundRect(ctx, 3, 3, 12, 4, 1, GLASS)
    ctx.fillStyle = '#e9eef2'
    ctx.fillRect(4.5, 10, 9, 42)
    ctx.fillStyle = '#c7d0d6'
    ctx.fillRect(6, 22, 6, 8)
    ctx.fillRect(6, 36, 6, 6)
    ctx.fillStyle = HEADLIGHT
    ctx.fillRect(3, 1.8, 2.5, 1.2)
    ctx.fillRect(12.5, 1.8, 2.5, 1.2)
    ctx.fillStyle = braking ? BRAKE : '#8c2a24'
    ctx.fillRect(3, 54.5, 3, 1.5)
    ctx.fillRect(12, 54.5, 3, 1.5)
  })
}

function truck(braking: boolean): ImageData {
  return sprite(18, 46, (ctx) => {
    roundRect(ctx, 2, 1.5, 14, 11, 3, '#c9792a', 'rgba(20,28,32,0.6)')
    roundRect(ctx, 3.5, 3, 11, 3.5, 1, GLASS)
    roundRect(ctx, 1.5, 14, 15, 30.5, 1.5, '#e9eef2', 'rgba(20,28,32,0.6)')
    ctx.fillStyle = '#c7d0d6'
    ctx.fillRect(3, 17, 12, 1)
    ctx.fillRect(3, 24, 12, 1)
    ctx.fillRect(3, 31, 12, 1)
    ctx.fillStyle = HEADLIGHT
    ctx.fillRect(3, 1.8, 2.5, 1.2)
    ctx.fillRect(12.5, 1.8, 2.5, 1.2)
    ctx.fillStyle = braking ? BRAKE : '#8c2a24'
    ctx.fillRect(3, 43, 3, 1.5)
    ctx.fillRect(12, 43, 3, 1.5)
  })
}

function bike(): ImageData {
  return sprite(10, 22, (ctx) => {
    ctx.strokeStyle = INK
    ctx.lineCap = 'round'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(5, 1.5)
    ctx.lineTo(5, 20.5)
    ctx.stroke()
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(1.5, 5)
    ctx.lineTo(8.5, 5)
    ctx.stroke()
    ctx.beginPath()
    ctx.ellipse(5, 11, 4.2, 3, 0, 0, Math.PI * 2)
    ctx.fillStyle = '#0b7a6a'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(5, 10.5, 2.3, 0, Math.PI * 2)
    ctx.fillStyle = '#f2b705'
    ctx.fill()
  })
}

function trafficLight(lit: 'red' | 'green'): ImageData {
  return sprite(12, 26, (ctx) => {
    roundRect(ctx, 1, 1, 10, 24, 3, INK, '#ffffff')
    const lamp = (y: number, on: boolean, color: string) => {
      ctx.beginPath()
      ctx.arc(6, y, 3, 0, Math.PI * 2)
      ctx.fillStyle = on ? color : '#46545b'
      ctx.fill()
    }
    lamp(6.5, lit === 'red', '#ff3b30')
    lamp(13, false, '#ffcc00')
    lamp(19.5, lit === 'green', '#34c759')
  })
}

function stopSign(): ImageData {
  return sprite(20, 20, (ctx) => {
    const r = 9
    ctx.beginPath()
    for (let k = 0; k < 8; k++) {
      const a = Math.PI / 8 + (k * Math.PI) / 4
      ctx.lineTo(10 + r * Math.cos(a), 10 + r * Math.sin(a))
    }
    ctx.closePath()
    ctx.fillStyle = '#c42e2f'
    ctx.fill()
    ctx.lineWidth = 1.2
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 5px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('ARRÊT', 10, 10.5)
  })
}

function yieldSign(): ImageData {
  return sprite(20, 20, (ctx) => {
    ctx.beginPath()
    ctx.moveTo(1.5, 3.5)
    ctx.lineTo(18.5, 3.5)
    ctx.lineTo(10, 18.5)
    ctx.closePath()
    ctx.fillStyle = '#c42e2f'
    ctx.fill()
    ctx.lineJoin = 'round'
    ctx.lineWidth = 1.2
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(5.5, 6)
    ctx.lineTo(14.5, 6)
    ctx.lineTo(10, 14)
    ctx.closePath()
    ctx.fillStyle = '#ffffff'
    ctx.fill()
  })
}

function noTurn(): ImageData {
  return sprite(18, 18, (ctx) => {
    ctx.beginPath()
    ctx.arc(9, 9, 8, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = '#c42e2f'
    ctx.stroke()
    ctx.strokeStyle = INK
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.moveTo(11, 14)
    ctx.lineTo(11, 8)
    ctx.quadraticCurveTo(11, 5.5, 8, 5.5)
    ctx.lineTo(5, 5.5)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(6.5, 3.5)
    ctx.lineTo(4.5, 5.5)
    ctx.lineTo(6.5, 7.5)
    ctx.stroke()
    ctx.strokeStyle = '#c42e2f'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(3.5, 3.5)
    ctx.lineTo(14.5, 14.5)
    ctx.stroke()
  })
}

function arrow(color: string, halo: string | null): ImageData {
  return sprite(22, 16, (ctx) => {
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const draw = () => {
      ctx.beginPath()
      ctx.moveTo(2, 8)
      ctx.lineTo(18, 8)
      ctx.moveTo(12, 2.5)
      ctx.lineTo(18.5, 8)
      ctx.lineTo(12, 13.5)
      ctx.stroke()
    }
    if (halo) {
      ctx.strokeStyle = halo
      ctx.lineWidth = 5
      draw()
    }
    ctx.strokeStyle = color
    ctx.lineWidth = 2.4
    draw()
  })
}

function closedMark(): ImageData {
  return sprite(12, 12, (ctx) => {
    ctx.strokeStyle = '#c42e2f'
    ctx.lineWidth = 2
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(3, 3)
    ctx.lineTo(9, 9)
    ctx.moveTo(9, 3)
    ctx.lineTo(3, 9)
    ctx.stroke()
  })
}

function bikeMark(): ImageData {
  return sprite(20, 14, (ctx) => {
    ctx.beginPath()
    ctx.roundRect(0.5, 0.5, 19, 13, 3)
    ctx.fillStyle = '#0b7a6a'
    ctx.fill()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 1.1
    for (const x of [5.5, 14.5]) {
      ctx.beginPath()
      ctx.arc(x, 8.5, 2.6, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.moveTo(5.5, 8.5)
    ctx.lineTo(9, 4.5)
    ctx.lineTo(12.5, 4.5)
    ctx.lineTo(14.5, 8.5)
    ctx.moveTo(9, 4.5)
    ctx.lineTo(10, 8.5)
    ctx.lineTo(12.5, 4.5)
    ctx.stroke()
  })
}

/** Image names, all prefixed `tc-`: car-<tint>, car-<tint>-stop, bus, bus-stop, truck, truck-stop, bike, light-red, light-green, stop-sign, yield-sign, no-turn, arrow, arrow-paint, closed-mark, bike-mark. */
export function addVehicleIcons(map: MapLibreMap) {
  // Prefixed: the base map style ships its own images, one of them named `arrow`.
  const add = (name: string, data: ImageData) => {
    const id = `tc-${name}`
    if (!map.hasImage(id)) map.addImage(id, data, { pixelRatio: PIXEL_RATIO })
  }
  for (let t = 0; t < CAR_TINTS; t++) {
    add(`car-${t}`, car(CAR_COLORS[t], false))
    add(`car-${t}-stop`, car(CAR_COLORS[t], true))
  }
  add('bus', bus(false))
  add('bus-stop', bus(true))
  add('truck', truck(false))
  add('truck-stop', truck(true))
  add('bike', bike())
  add('light-red', trafficLight('red'))
  add('light-green', trafficLight('green'))
  add('stop-sign', stopSign())
  add('yield-sign', yieldSign())
  add('no-turn', noTurn())
  add('arrow', arrow(INK, 'rgba(255,255,255,0.9)'))
  add('arrow-paint', arrow('#ffffff', null))
  add('closed-mark', closedMark())
  add('bike-mark', bikeMark())
}
