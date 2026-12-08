import { existsSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'

// Node lance le TypeScript sans build : un module importé mais absent de l'image arrête le proxy au démarrage.
const root = new URL('../../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')

/** Fichiers chargés à l'exécution depuis `entry`. Les `import type` sont effacés par Node. */
function loadedFrom(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen
  seen.add(entry)
  for (const [, path] of read(entry).matchAll(/^(?:import|export)(?! type\b)[^'"]*?from '(\.[^']+)'/gm)) loadedFrom(posix.join(posix.dirname(entry), path), seen)
  return seen
}

describe('image du proxy OSM', () => {
  // La même image lance le proxy (server.ts) et le service de découpage des GTFS (gtfs-worker.ts).
  const files = [...loadedFrom('services/osm-proxy/gtfs-worker.ts', loadedFrom('services/osm-proxy/server.ts'))]

  it('copie chaque module que le serveur et le service de découpage chargent, et son contexte de build le laisse passer', () => {
    const dockerfile = read('services/osm-proxy/Dockerfile')
    const allowed = read('services/osm-proxy/Dockerfile.dockerignore').split('\n')
    for (const file of ['src/engine/studyArea.ts', 'src/engine/gtfs.ts', 'src/engine/geo.ts', 'src/engine/zip.ts', 'src/engine/gtfsCell.ts', 'src/engine/gtfsSources.ts']) expect(files).toContain(file)
    for (const file of files) {
      expect(existsSync(new URL(file, root)), file).toBe(true)
      expect(dockerfile).toMatch(new RegExp(`^COPY (?:\\S+ )*${file.replaceAll('.', '\\.')} `, 'm'))
      expect(allowed).toContain(`!${file}`)
    }
  })
})
