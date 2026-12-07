import { describe, expect, it } from 'vitest'
import { DEFAULT_DEMAND } from '../engine/demand'
import type { DemandParams } from '../engine/types'
import sidebar from './Sidebar.tsx?raw'
import { withDefaultParams } from '../state/projectFile'
import { addLanduse, ASSUMPTION_KEYS, defaultText, differsFromDefault, resetField, removeLanduse, renameLanduse, resetParams, setHour, setLanduseKind } from './assumptions'

/** Keys left out of the panel on purpose, each with the reason. */
const EXCEPTIONS: Partial<Record<keyof DemandParams, string>> = {
  valueOfTime: 'edited in its own section, ValueOfTimeParams, with the source of its defaults',
  hcm: 'edited in its own section, HcmParams, with the source of its defaults',
}

describe('assumptions panel', () => {
  it('covers every DemandParams key', () => {
    const covered = new Set<string>([...ASSUMPTION_KEYS, ...Object.keys(EXCEPTIONS)])
    expect(Object.keys(DEFAULT_DEMAND).filter((k) => !covered.has(k))).toEqual([])
    expect(ASSUMPTION_KEYS.filter((k) => !(k in DEFAULT_DEMAND))).toEqual([])
  })

  it('shows each key in the panel source', () => {
    for (const k of ASSUMPTION_KEYS) expect(sidebar.includes(`params.${k}`) || sidebar.includes(`'${k}'`), k).toBe(true)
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
    for (const label of ['courbe du modèle', 'courbes du modèle', 'poids du modèle', 'parts du modèle', 'voir ci-dessus']) expect(sidebar.includes(label), label).toBe(false)
  })

  it('keeps a removed landuse row removed when the project is reopened', () => {
    const { retail: _r, ...fewer } = DEFAULT_DEMAND.landuseKinds
    expect(withDefaultParams({ ...DEFAULT_DEMAND, landuseKinds: fewer }).landuseKinds).toEqual(fewer)
  })
})
