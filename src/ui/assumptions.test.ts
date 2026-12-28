import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { buildingKindIn, DEFAULT_DEMAND } from '../engine/demand'
import type { Building, BuildingKind, DemandParams } from '../engine/types'
import panel from './AssumptionsPanel.tsx?raw'
import { withDefaultParams } from '../state/projectFile'
import { addLanduse, ASSUMPTION_KEYS, defaultText, differsFromDefault, resetField, removeLanduse, renameLanduse, resetParams, setHour, setLanduseKind } from './assumptions'

/** Keys left out of the panel on purpose, each with the reason. */
const EXCEPTIONS: Partial<Record<keyof DemandParams, string>> = {
  valueOfTime: 'edited in its own section, ValueOfTimeParams, with the source of its defaults',
  countConfidence: 'edited in its own section, CountConfidenceParams, with its formula',
  hcm: 'edited in its own section, HcmParams, with the source of its defaults',
}

describe('assumptions panel', () => {
  it('covers every DemandParams key', () => {
    const covered = new Set<string>([...ASSUMPTION_KEYS, ...Object.keys(EXCEPTIONS)])
    expect(Object.keys(DEFAULT_DEMAND).filter((k) => !covered.has(k))).toEqual([])
    expect(ASSUMPTION_KEYS.filter((k) => !(k in DEFAULT_DEMAND))).toEqual([])
  })

  it('shows each key in the panel source', () => {
    for (const k of ASSUMPTION_KEYS) expect(panel.includes(`params.${k}`) || panel.includes(`'${k}'`), k).toBe(true)
  })

  it('edits each new key and restores the default', () => {
    const edited: DemandParams = {
      ...DEFAULT_DEMAND,
      otherHomeShare: 0.9,
      distanceDecayPerKm: 2,
      zoneSizeM: 100,
      landuseKinds: { farm: 'other' },
      hourlyProfile: setHour(DEFAULT_DEMAND.hourlyProfile, 3, 9),
      outboundShare: setHour(DEFAULT_DEMAND.outboundShare, 3, 0.1),
      busesPerHour: setHour(DEFAULT_DEMAND.busesPerHour, 3, 12),
    }
    for (const k of ['otherHomeShare', 'distanceDecayPerKm', 'zoneSizeM', 'landuseKinds', 'hourlyProfile', 'outboundShare', 'busesPerHour'] as const) {
      expect(edited[k]).not.toEqual(DEFAULT_DEMAND[k])
      expect(resetParams(edited, [k])[k]).toEqual(DEFAULT_DEMAND[k])
    }
    expect(resetParams(edited, ASSUMPTION_KEYS)).toEqual(DEFAULT_DEMAND)
    expect(resetParams(edited, ['zoneSizeM']).otherHomeShare).toBe(0.9)
  })

  it('does not mutate the defaults when resetting', () => {
    const p = resetParams(DEFAULT_DEMAND, ['hourlyProfile'])
    p.hourlyProfile[0] = 99
    expect(DEFAULT_DEMAND.hourlyProfile[0]).not.toBe(99)
  })

  it('edits the landuse table', () => {
    const t = DEFAULT_DEMAND.landuseKinds
    expect(setLanduseKind(t, 'retail', 'industrial').retail).toBe('industrial')
    expect(removeLanduse(t, 'retail')).not.toHaveProperty('retail')
    expect(Object.keys(renameLanduse(t, 'retail', 'mall'))).toEqual(['residential', 'commercial', 'mall', 'industrial'])
    expect(renameLanduse(t, 'retail', 'commercial')).toBe(t)
    const added = addLanduse(addLanduse(t))
    expect(added.nouveau).toBe('other')
    expect(added.nouveau2).toBe('other')
    expect(t).not.toHaveProperty('nouveau')
  })

  it('restores one entry of a group and leaves the others', () => {
    const edited: DemandParams = {
      ...DEFAULT_DEMAND,
      modeConstants: { ...DEFAULT_DEMAND.modeConstants, bike: 5, transit: 6 },
      poleProfiles: {
        ...DEFAULT_DEMAND.poleProfiles,
        school: setHour(DEFAULT_DEMAND.poleProfiles.school, 3, 9),
        hospital: setHour(DEFAULT_DEMAND.poleProfiles.hospital, 3, 9),
      },
    }
    const bike = resetField(edited, 'modeConstants', 'bike')
    expect(bike.modeConstants).toEqual({
      ...DEFAULT_DEMAND.modeConstants,
      transit: 6,
    })
    const school = resetField(edited, 'poleProfiles', 'school')
    expect(school.poleProfiles.school).toEqual(DEFAULT_DEMAND.poleProfiles.school)
    expect(school.poleProfiles.hospital).toEqual(edited.poleProfiles.hospital)
    expect(differsFromDefault(edited, 'modeConstants', 'bike')).toBe(true)
    expect(differsFromDefault(bike, 'modeConstants', 'bike')).toBe(false)
  })

  it('shows the default of every entry, taken from DEFAULT_DEMAND', () => {
    expect(defaultText('modeConstants', 'bike')).toBe(String(DEFAULT_DEMAND.modeConstants.bike))
    expect(defaultText('attraction', 'point')).toBe(String(DEFAULT_DEMAND.attraction.point))
    expect(defaultText('calmingSpeedKmh', Object.keys(DEFAULT_DEMAND.calmingSpeedKmh)[0])).toBe(String(Object.values(DEFAULT_DEMAND.calmingSpeedKmh)[0]))
    for (const k of ['hourlyProfile', 'outboundShare', 'busesPerHour', 'truckHourly'] as const) expect(defaultText(k)).toBe(DEFAULT_DEMAND[k].join(' '))
    for (const kind of Object.keys(DEFAULT_DEMAND.poleProfiles) as (keyof typeof DEFAULT_DEMAND.poleProfiles)[])
      expect(defaultText('poleProfiles', kind)).toBe(DEFAULT_DEMAND.poleProfiles[kind].join(' '))
    for (const c of Object.keys(DEFAULT_DEMAND.truckShare) as (keyof typeof DEFAULT_DEMAND.truckShare)[])
      expect(defaultText('truckShare', c)).toBe(`${Math.round(DEFAULT_DEMAND.truckShare[c] * 1000) / 10} %`)
    for (const l of Object.keys(DEFAULT_DEMAND.landuseKinds)) expect(defaultText('landuseKinds')).toContain(l)
  })

  it('has no placeholder label left in the panel', () => {
    for (const label of ['courbe du modèle', 'courbes du modèle', 'poids du modèle', 'parts du modèle', 'voir ci-dessus']) expect(panel.includes(label), label).toBe(false)
  })

  it('keeps a removed landuse row removed when the project is reopened', () => {
    const { retail: _r, ...fewer } = DEFAULT_DEMAND.landuseKinds
    expect(withDefaultParams({ ...DEFAULT_DEMAND, landuseKinds: fewer }).landuseKinds).toEqual(fewer)
  })
})

describe('renameLanduse', () => {
  const INHERITED = Object.getOwnPropertyNames(Object.prototype)
  const kind = fc.constantFrom<BuildingKind>('residential', 'commercial', 'industrial', 'other')
  /** Integers around the array index limit, and near misses that are plain text keys. */
  const NUMERIC = ['0', '12', '4294967294', '4294967295', '012', '-1', '1.5']
  const name = fc.oneof(fc.constantFrom(...INHERITED, ...NUMERIC, 'retail', 'farm'), fc.integer({ min: 0, max: 2 ** 33 }).map(String), fc.string())
  const typed = fc.oneof(name, name.map((n) => `  ${n} `), fc.constantFrom('', '   '))
  // Built with `Object.fromEntries`, so that `__proto__` is an own row like any other.
  const table = fc.uniqueArray(fc.tuple(name, kind), { minLength: 1, maxLength: 8, selector: ([n]) => n }).map((rows) => Object.fromEntries(rows))
  /** A table, one of its rows, and the text typed in that row's field: free text, or the name of any row. */
  const renaming = table.chain((t) => fc.tuple(fc.constant(t), fc.constantFrom(...Object.keys(t)), fc.oneof(typed, fc.constantFrom(...Object.keys(t)))))
  // Asks the JavaScript engine itself: an array index is listed before a text key written earlier.
  const isArrayIndex = (n: string) => n !== '-' && Object.keys(Object.fromEntries([['-', 0], [n, 0]]))[0] === n
  const refused = (t: Record<string, BuildingKind>, from: string, key: string) => !key || isArrayIndex(key) || (key !== from && Object.keys(t).includes(key))
  const start = DEFAULT_DEMAND.landuseKinds
  const examples = [...INHERITED, ...NUMERIC].map((n): [[Record<string, BuildingKind>, string, string]] => [[start, 'retail', n]])

  it('takes every name inherited from Object.prototype, at the same place with the same kind', () => {
    for (const to of INHERITED) {
      const expected = Object.entries(start).map(([k, v]) => [k === 'retail' ? to : k, v])
      expect(Object.entries(renameLanduse(start, 'retail', to)), to).toEqual(expected)
    }
  })

  it('refuses an array index, which JavaScript would move to the head of the table', () => {
    for (const to of ['12', '0', ' 12 ', '4294967294']) expect(renameLanduse(start, 'retail', to), to).toBe(start)
    for (const to of ['012', '-1', '1.5', '4294967295']) expect(Object.keys(renameLanduse(start, 'retail', to)), to).toEqual(['residential', 'commercial', to, 'industrial'])
  })

  it('property: refuses only an empty name, an array index or the name of another row, and then returns the same table', async () => {
    await fc.assert(
      fc.property(renaming, ([t, from, to]) => {
        expect(renameLanduse(t, from, to) === t).toBe(refused(t, from, to.trim()))
      }),
      { examples },
    )
  })

  it('property: an accepted rename keeps every row and kind and overwrites no other row', async () => {
    await fc.assert(
      fc.property(renaming, ([t, from, to]) => {
        const key = to.trim()
        fc.pre(!refused(t, from, key))
        const next = renameLanduse(t, from, to)
        const expected = Object.entries(t).map(([k, v]) => [k === from ? key : k, v])
        expect(Object.entries(next).sort()).toEqual(expected.sort())
      }),
      { examples },
    )
  })

  it('property: a text row stays in its place, whatever the name typed and the other rows', async () => {
    await fc.assert(
      fc.property(renaming, ([t, from, to]) => {
        fc.pre(!isArrayIndex(from))
        const next = renameLanduse(t, from, to)
        const key = next === t ? from : to.trim()
        expect(Object.keys(next)).toEqual(Object.keys(t).map((k) => (k === from ? key : k)))
      }),
      { examples },
    )
  })

  it('property: never changes the table it receives', async () => {
    await fc.assert(
      fc.property(renaming, ([t, from, to]) => {
        const before = Object.entries(t)
        renameLanduse(t, from, to)
        expect(Object.entries(t)).toEqual(before)
      }),
      { examples },
    )
  })

  it('keeps an inherited name through a save and a reopening, and the engine gives it the chosen kind', () => {
    for (const to of INHERITED) {
      const landuseKinds = renameLanduse(setLanduseKind(addLanduse(start), 'nouveau', 'industrial'), 'nouveau', to)
      const reopened = withDefaultParams(JSON.parse(JSON.stringify({ ...DEFAULT_DEMAND, landuseKinds })))
      expect(Object.entries(reopened.landuseKinds), to).toEqual([...Object.entries(start), [to, 'industrial']])
      expect(buildingKindIn({ kind: 'other', landuse: to } as Building, reopened), to).toBe('industrial')
    }
  })
})
