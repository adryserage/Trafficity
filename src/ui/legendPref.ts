/** Whether the map legend is open, kept in localStorage so it survives reloads (browser and desktop webview). */
const KEY = 'trafficity.legendOpen'

type PrefStorage = Pick<Storage, 'getItem' | 'setItem'>

function defaultStorage(): PrefStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}

/** The last state the user chose; closed when nothing valid is stored or storage is unavailable. */
export function readLegendOpen(storage: PrefStorage | undefined = defaultStorage()): boolean {
  try {
    return storage?.getItem(KEY) === 'open'
  } catch {
    return false
  }
}

export function writeLegendOpen(open: boolean, storage: PrefStorage | undefined = defaultStorage()): void {
  try {
    storage?.setItem(KEY, open ? 'open' : 'closed')
  } catch {
    // Storage full or blocked: the legend still works, it just reopens closed next time.
  }
}
