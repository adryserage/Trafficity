import { describe, expect, it } from "vitest"
import { parseMontrealCounts } from "../engine/counts"
import {
  inQuebec,
  neighborTiles,
  ringBbox,
  tileAt,
  tileBbox,
  tileKey,
} from "./tiles"

const plateau = tileAt(-73.58, 45.523)

describe("cases voisines", () => {
  it("donne les 8 cases autour d’un secteur, sans lui-même ni doublon", () => {
    const around = neighborTiles(plateau)
    expect(around).toHaveLength(8)
    expect(new Set(around.map(tileKey)).size).toBe(8)
    expect(around.map(tileKey)).not.toContain(tileKey(plateau))
    const [w, s, e, n] = tileBbox(plateau)
    for (const t of around) {
      const [tw, ts, te, tn] = tileBbox(t)
      // Each neighbour lies inside the 3 × 3 km square centred on the sector.
      expect(
        tw >= w - (e - w) * 1.5 &&
          te <= e + (e - w) * 1.5 &&
          ts >= s - (n - s) &&
          tn <= n + (n - s),
      ).toBe(true)
    }
  })

  it("retire les cases hors du Québec", () => {
    const edge = tileAt(-73.58, 45.0)
    expect(neighborTiles(edge).every(inQuebec)).toBe(true)
    expect(neighborTiles(edge).length).toBeLessThan(8)
  })

  it("le carré de 3 × 3 km contient la case et ses voisines", () => {
    const [w, s, e, n] = ringBbox(plateau)
    const [cw, cs, ce, cn] = tileBbox(plateau)
    expect(w).toBeLessThan(cw)
    expect(s).toBeLessThan(cs)
    expect(e).toBeGreaterThan(ce)
    expect(n).toBeGreaterThan(cn)
    expect((n - s) / (cn - cs)).toBeCloseTo(3, 5)
  })

  it("les comptages d’une case voisine passent le filtre du carré, pas celui de la case seule", () => {
    const [cw, cs, ce, cn] = tileBbox(plateau)
    const lon = ce + (ce - cw) / 2
    const lat = (cs + cn) / 2
    const header = [
      "Id_Reference",
      "Id_Intersection",
      "Nom_Intersection",
      "Date",
      "Heure",
      "Minute",
      "Code_Banque",
      "Longitude",
      "Latitude",
      "NBLT",
      "NBT",
      "NBRT",
      "SBLT",
      "SBT",
      "SBRT",
      "EBLT",
      "EBT",
      "EBRT",
      "WBLT",
      "WBT",
      "WBRT",
    ]
    const row = [
      "1",
      "7",
      "Rue test",
      "2027-05-04",
      "8",
      "0",
      "0",
      String(lon),
      String(lat),
      ...new Array(12).fill("5"),
    ]
    const csv = [header.join(","), row.join(",")].join("\n")
    expect(parseMontrealCounts(csv, tileBbox(plateau))).toHaveLength(0)
    expect(parseMontrealCounts(csv, ringBbox(plateau))).toHaveLength(1)
  })
})
