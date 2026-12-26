// Every model figure the wiki cites comes from the engine. Each row formats the value of the code the way the page
// writes it and checks that the page contains that text: when a value changes in the code, the test fails until the
// page follows.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BPR_ALPHA, BPR_BETA, BUS_PCE, BUS_WAIT_HALF_INTERVAL_MIN, CONGESTED_VC, CONVERGENCE_CHANGE, CONVERGENCE_VC, MAX_ITERATIONS } from '../../src/engine/assign'
import { CALIBRATION_SIDE_KM } from '../../src/engine/commute'
import { CALIBRATION_FACTOR_MAX, CALIBRATION_FACTOR_MIN, geh, NODE_RADIUS_M } from '../../src/engine/counts'
import { CAR_OCCUPANCY, DEFAULT_DEMAND, DEFAULT_LEVEL_CROSSING_DELAY_S, TRUCK_PCE } from '../../src/engine/demand'
import { SIGNAL_LOST_S } from '../../src/engine/graph'
import { SHARE_NEAR_STOPS, STOP_SNAP_M } from '../../src/engine/gtfs'
import { MODAL_SURVEYS } from '../../src/engine/modalSplit'
import { OD_MAX_TEXT_BYTES } from '../../src/engine/od'
import { ROAD_CLASSES } from '../../src/engine/roadClasses'
import { DELAY_THRESHOLDS } from '../../src/engine/service'
import { CYCLE_RANGE_S, MAIN_GREEN_RANGE_PCT, SIGNAL_MATCH_M } from '../../src/engine/signalPlans'
import { DEFAULT_CYCLE_S, DEFAULT_MAIN_GREEN } from '../../src/engine/types'
import { DEMO_MAX_SECTORS } from '../../src/state/demo'
import { TILE_KM } from '../../src/state/tiles'

/** French number as the pages write it: space between thousands, decimal comma. */
function fr(v: number, decimales?: number): string {
  const texte = decimales === undefined ? String(v) : v.toFixed(decimales)
  const [entier, decimal] = texte.split('.')
  const signe = entier.startsWith('-') ? '−' : ''
  const groupes = entier.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return signe + groupes + (decimal ? `,${decimal}` : '')
}
const pct = (part: number) => `${fr(Math.round(part * 1000) / 10)} %`

/** English number as the pages write it: comma between thousands, decimal point. */
function en(v: number, decimales?: number): string {
  const texte = decimales === undefined ? String(v) : v.toFixed(decimales)
  const [entier, decimal] = texte.split('.')
  const signe = entier.startsWith('-') ? '−' : ''
  const groupes = entier.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return signe + groupes + (decimal ? `.${decimal}` : '')
}
const pctEn = (part: number) => `${en(Math.round(part * 1000) / 10)}%`

const d = DEFAULT_DEMAND
const rc = ROAD_CLASSES
const cc = d.countConfidence
const montreal = MODAL_SURVEYS.montreal.published
const quebec = MODAL_SURVEYS.quebec.published

/** [page, text the page must contain, built from the code]. */
const citations: [string, string][] = [
  // Le modèle
  ['fr-Le-modele.md', `secteur de ${fr(TILE_KM)} km de côté`],
  ['fr-Le-modele.md', `| Autoroute | ${fr(rc.motorway.speedKmh)} km/h | ${fr(rc.motorway.capacityPerLane)} véh./h |`],
  ['fr-Le-modele.md', `| Artère principale | ${fr(rc.primary.speedKmh)} km/h | ${fr(rc.primary.capacityPerLane)} véh./h |`],
  ['fr-Le-modele.md', `| Collectrice | ${fr(rc.tertiary.speedKmh)} km/h | ${fr(rc.tertiary.capacityPerLane)} véh./h |`],
  ['fr-Le-modele.md', `| Rue résidentielle | ${fr(rc.residential.speedKmh)} km/h | ${fr(rc.residential.capacityPerLane)} véh./h |`],
  ['fr-Le-modele.md', `| Rue partagée | ${fr(rc.living_street.speedKmh)} km/h | ${fr(rc.living_street.capacityPerLane)} véh./h |`],
  ['fr-Le-modele.md', `(${fr(rc.residential.speedKmh)} km/h en zone bâtie, ${fr(rc.living_street.speedKmh)} km/h sur une rue partagée)`],
  ['fr-Le-modele.md', `roule à ${fr(d.calmingSpeedKmh.bump)} km/h pour un dos d'âne et ${fr(d.calmingSpeedKmh.table)} km/h pour les autres`],
  ['fr-Le-modele.md', `attente moyenne de ${fr(DEFAULT_LEVEL_CROSSING_DELAY_S)} s`],
  ['fr-Le-modele.md', `zones de demande de ${fr(d.zoneSizeM)} m de côté`],
  ['fr-Le-modele.md', `${fr(d.tripsPer100m2Home)} déplacements par jour pour 100 m² de logement`],
  ['fr-Le-modele.md', `${fr(d.attraction.residential)} pour un logement, ${fr(d.attraction.commercial)} pour un commerce, ${fr(d.attraction.industrial)} pour une industrie`],
  ['fr-Le-modele.md', `un immeuble compte au plus ${fr(d.maxBuildingFloorM2)} m² de surface de plancher`],
  ['fr-Le-modele.md', `facteur e^(−${fr(d.distanceDecayPerKm)} × distance en km)`],
  ['fr-Le-modele.md', `dans un carré de ${fr(CALIBRATION_SIDE_KM)} km centré sur Montréal`],
  ['fr-Le-modele.md', `${pct(d.throughShare)} de ce trafic de bord traverse le secteur`],
  ['fr-Le-modele.md', `au moins ${pct(d.odWholeZoneShare)} de sa surface dans le secteur`],
  ['fr-Le-modele.md', `${fr(d.modeConstants.car)} pour la voiture, ${fr(d.modeConstants.bike)} pour le vélo, ${fr(d.modeConstants.transit)} pour l'autobus`],
  ['fr-Le-modele.md', `Poids d'une minute de trajet : ${fr(d.timeWeightPerMin)}.`],
  ['fr-Le-modele.md', `Vitesse à vélo : ${fr(d.bikeSpeedKmh)} km/h.`],
  ['fr-Le-modele.md', `marche jusqu'à l'arrêt de ${fr(d.walkAccessM)} m au plus, attente moyenne égale à ${fr(BUS_WAIT_HALF_INTERVAL_MIN)} minutes`],
  ['fr-Le-modele.md', `Une voiture porte en moyenne ${fr(CAR_OCCUPANCY)} personne.`],
  ['fr-Le-modele.md', `| Montréal ${MODAL_SURVEYS.montreal.year} (ARTM) | ${fr(montreal.car)} % | ${fr(montreal.transit)} % | ${fr(montreal.active)} % |`],
  ['fr-Le-modele.md', `| Québec-Lévis ${MODAL_SURVEYS.quebec.year} (CMQ et MTMD) | ${fr(quebec.car)} % | ${fr(quebec.transit)} % | ${fr(quebec.active)} % |`],
  ['fr-Le-modele.md', `${pct(d.truckShare.residential)} sur une rue résidentielle, ${pct(d.truckShare.primary)} sur une artère principale`],
  ['fr-Le-modele.md', `Un camion compte comme ${fr(d.truckPce)} voitures dans la charge d'une rue, comme un autobus.`],
  ['fr-Le-modele.md', `après ${fr(MAX_ITERATIONS)} itérations au plus, ou plus tôt quand aucun tronçon ne dépasse ${pct(CONVERGENCE_VC)} de sa capacité, ou quand les volumes bougent de moins de ${pct(CONVERGENCE_CHANGE)}`],
  ['fr-Le-modele.md', `temps = temps libre × (1 + ${fr(BPR_ALPHA)} × (volume / capacité)^${fr(BPR_BETA)})`],
  ['fr-Le-modele.md', `${fr(d.valueOfTime.driverPerHour)} $ l'heure pour le conducteur et ${fr(d.valueOfTime.passengerPerHour)} $ pour un passager`],
  ['fr-Le-modele.md', `cycle de ${fr(DEFAULT_CYCLE_S)} s, dont ${pct(DEFAULT_MAIN_GREEN)} du vert utile`],
  ['fr-Le-modele.md', `Chaque cycle perd ${fr(SIGNAL_LOST_S)} s en jaune et en rouge intégral.`],
  ['fr-Le-modele.md', `de ${fr(d.hcm.baseSaturation)} uvp/h par voie`],
  ['fr-Le-modele.md', `Trafficity garde ${fr(d.hcm.baseSaturation)}.`],
  ...(['A', 'B', 'C', 'D', 'E'] as const).map((niveau, i): [string, string] => [
    'fr-Le-modele.md',
    `| ${niveau} | ${fr(DELAY_THRESHOLDS.signal[i])} s | ${fr(DELAY_THRESHOLDS.stop[i])} s |`,
  ]),
  ['fr-Le-modele.md', `plus de ${fr(d.outlierRatio)} fois son comptage`],
  ['fr-Le-modele.md', `entre ${fr(CALIBRATION_FACTOR_MIN)} et ${fr(CALIBRATION_FACTOR_MAX)}`],
  ['fr-Le-modele.md', `| Demi-vie d'un comptage | ${fr(cc.halfLifeYears)} ans |`],
  ['fr-Le-modele.md', `| Facteur d'âge sans date | ${fr(cc.undatedFactor)} |`],
  ['fr-Le-modele.md', `Ville de Montréal ${fr(cc.source.montreal)}, MTMD ${fr(cc.source.mtmd)}, communauté ${fr(cc.source.communaute)}, fichier importé ${fr(cc.source.csv)} |`],
  ['fr-Le-modele.md', `caméra ${fr(cc.method.camera)}, tube pneumatique ${fr(cc.method.tube)}, comptage manuel ${fr(cc.method.manuel)}, inconnue ${fr(cc.method.inconnue)} |`],
  ['fr-Le-modele.md', `élevée à partir de ${fr(cc.high)}, moyenne à partir de ${fr(cc.medium)}, faible sinon |`],
  // Prise en main
  ['fr-Prise-en-main.md', `Elle garde ${fr(DEMO_MAX_SECTORS)} secteurs au plus`],
  ['fr-Prise-en-main.md', `cases de ${fr(TILE_KM)} km de côté`],
  // Les données et les formats
  ['fr-Les-donnees.md', `à moins de ${fr(NODE_RADIUS_M)} m`],
  ['fr-Les-donnees.md', `de ${fr(OD_MAX_TEXT_BYTES / 1024 / 1024)} Mo au plus`],
  ['fr-Format-comptages.md', `à moins de ${fr(NODE_RADIUS_M)} m`],
  ['fr-Format-plans-de-feux.md', `| de ${fr(CYCLE_RANGE_S[0])} à ${fr(CYCLE_RANGE_S[1])} |`],
  ['fr-Format-plans-de-feux.md', `| de ${fr(MAIN_GREEN_RANGE_PCT[0])} à ${fr(MAIN_GREEN_RANGE_PCT[1])} |`],
  ['fr-Format-plans-de-feux.md', `à moins de ${fr(SIGNAL_MATCH_M)} m`],
  ['fr-Format-GTFS.md', `à moins de ${fr(STOP_SNAP_M)} m d'une rue, et il faut ${pct(SHARE_NEAR_STOPS)} des arrêts`],
  // Scénarios et rapports
  ['fr-Scenarios-et-rapports.md', `durée du cycle (de ${fr(CYCLE_RANGE_S[0])} à ${fr(CYCLE_RANGE_S[1])} s), part du vert à l'axe principal (de ${fr(MAIN_GREEN_RANGE_PCT[0])} à ${fr(MAIN_GREEN_RANGE_PCT[1])} %)`],
  // FAQ et glossaire
  ['fr-FAQ-et-glossaire.md', `jusqu'à ${fr(MAX_ITERATIONS)} itérations d'affectation`],
  ['fr-FAQ-et-glossaire.md', `Chaque feu part d'un cycle de ${fr(DEFAULT_CYCLE_S)} s`],
  ['fr-FAQ-et-glossaire.md', `par exemple ${fr(rc.residential.capacityPerLane)} véhicules par heure sur une rue résidentielle`],
  ['fr-FAQ-et-glossaire.md', `un modèle à 150 voitures pour 100 comptées donne un GEH de ${fr(geh(150, 100), 1)}`],
  ['fr-FAQ-et-glossaire.md', `atteint ${pct(CONGESTED_VC)} de sa capacité`],
  ['fr-FAQ-et-glossaire.md', `un camion ou un autobus en vaut ${fr(TRUCK_PCE)} dans Trafficity`],

  // The model
  ['The-model.md', `on a sector ${en(TILE_KM)} km by ${en(TILE_KM)} km`],
  ['The-model.md', `| Motorway | ${en(rc.motorway.speedKmh)} km/h | ${en(rc.motorway.capacityPerLane)} veh/h |`],
  ['The-model.md', `| Principal arterial | ${en(rc.primary.speedKmh)} km/h | ${en(rc.primary.capacityPerLane)} veh/h |`],
  ['The-model.md', `| Collector | ${en(rc.tertiary.speedKmh)} km/h | ${en(rc.tertiary.capacityPerLane)} veh/h |`],
  ['The-model.md', `| Residential street | ${en(rc.residential.speedKmh)} km/h | ${en(rc.residential.capacityPerLane)} veh/h |`],
  ['The-model.md', `| Living street | ${en(rc.living_street.speedKmh)} km/h | ${en(rc.living_street.capacityPerLane)} veh/h |`],
  ['The-model.md', `(${en(rc.residential.speedKmh)} km/h in built-up areas, ${en(rc.living_street.speedKmh)} km/h on a living street)`],
  ['The-model.md', `runs at ${en(d.calmingSpeedKmh.bump)} km/h for a speed bump and ${en(d.calmingSpeedKmh.table)} km/h for the others`],
  ['The-model.md', `an average wait of ${en(DEFAULT_LEVEL_CROSSING_DELAY_S)} s`],
  ['The-model.md', `demand zones ${en(d.zoneSizeM)} m by ${en(d.zoneSizeM)} m`],
  ['The-model.md', `${en(d.tripsPer100m2Home)} trips per day per 100 m² of housing`],
  ['The-model.md', `${en(d.attraction.residential)} for a dwelling, ${en(d.attraction.commercial)} for a shop, ${en(d.attraction.industrial)} for an industry`],
  ['The-model.md', `a building counts at most ${en(d.maxBuildingFloorM2)} m² of floor area`],
  ['The-model.md', `factor e^(−${en(d.distanceDecayPerKm)} × distance in km)`],
  ['The-model.md', `over a ${en(CALIBRATION_SIDE_KM)} km square centred on Montréal`],
  ['The-model.md', `${pctEn(d.throughShare)} of this edge traffic crosses the sector`],
  ['The-model.md', `at least ${pctEn(d.odWholeZoneShare)} of its area inside the sector`],
  ['The-model.md', `${en(d.modeConstants.car)} for the car, ${en(d.modeConstants.bike)} for the bicycle, ${en(d.modeConstants.transit)} for the bus`],
  ['The-model.md', `Weight of one minute of travel: ${en(d.timeWeightPerMin)}.`],
  ['The-model.md', `Cycling speed: ${en(d.bikeSpeedKmh)} km/h.`],
  ['The-model.md', `walk to the stop of ${en(d.walkAccessM)} m at most, average wait equal to ${en(BUS_WAIT_HALF_INTERVAL_MIN)} minutes`],
  ['The-model.md', `A car carries ${en(CAR_OCCUPANCY)} people on average.`],
  ['The-model.md', `| Montreal ${MODAL_SURVEYS.montreal.year} (ARTM) | ${en(montreal.car)}% | ${en(montreal.transit)}% | ${en(montreal.active)}% |`],
  ['The-model.md', `| Quebec-Lévis ${MODAL_SURVEYS.quebec.year} (CMQ and MTMD) | ${en(quebec.car)}% | ${en(quebec.transit)}% | ${en(quebec.active)}% |`],
  ['The-model.md', `${pctEn(d.truckShare.residential)} on a residential street, ${pctEn(d.truckShare.primary)} on a principal arterial`],
  ['The-model.md', `A truck counts as ${en(d.truckPce)} cars in a street's load, like a bus.`],
  ['The-model.md', `after ${en(MAX_ITERATIONS)} iterations at most, or earlier when no link exceeds ${pctEn(CONVERGENCE_VC)} of its capacity, or when volumes move by less than ${pctEn(CONVERGENCE_CHANGE)}`],
  ['The-model.md', `time = free-flow time × (1 + ${en(BPR_ALPHA)} × (volume / capacity)^${en(BPR_BETA)})`],
  ['The-model.md', `$${en(d.valueOfTime.driverPerHour)} per hour for the driver and $${en(d.valueOfTime.passengerPerHour)} for a passenger`],
  ['The-model.md', `a ${en(DEFAULT_CYCLE_S)} s cycle, with ${pctEn(DEFAULT_MAIN_GREEN)} of effective green`],
  ['The-model.md', `Each cycle loses ${en(SIGNAL_LOST_S)} s to yellow and all-red.`],
  ['The-model.md', `is ${en(d.hcm.baseSaturation)} pcu/h per lane`],
  ['The-model.md', `Trafficity keeps ${en(d.hcm.baseSaturation)}.`],
  ...(['A', 'B', 'C', 'D', 'E'] as const).map((niveau, i): [string, string] => [
    'The-model.md',
    `| ${niveau} | ${en(DELAY_THRESHOLDS.signal[i])} s | ${en(DELAY_THRESHOLDS.stop[i])} s |`,
  ]),
  ['The-model.md', `more than ${en(d.outlierRatio)} times its count`],
  ['The-model.md', `between ${en(CALIBRATION_FACTOR_MIN)} and ${en(CALIBRATION_FACTOR_MAX)}`],
  ['The-model.md', `| Half-life of a count | ${en(cc.halfLifeYears)} years |`],
  ['The-model.md', `| Age factor without a date | ${en(cc.undatedFactor)} |`],
  ['The-model.md', `City of Montréal ${en(cc.source.montreal)}, MTMD ${en(cc.source.mtmd)}, community ${en(cc.source.communaute)}, imported file ${en(cc.source.csv)} |`],
  ['The-model.md', `camera ${en(cc.method.camera)}, pneumatic tube ${en(cc.method.tube)}, manual count ${en(cc.method.manuel)}, unknown ${en(cc.method.inconnue)} |`],
  ['The-model.md', `high from ${en(cc.high)}, medium from ${en(cc.medium)}, low otherwise |`],
  // Getting started
  ['Getting-started.md', `It keeps ${en(DEMO_MAX_SECTORS)} sectors at most`],
  ['Getting-started.md', `${en(TILE_KM)} km by ${en(TILE_KM)} km squares`],
  // Data and formats
  ['Data.md', `within ${en(NODE_RADIUS_M)} m`],
  ['Data.md', `of ${en(OD_MAX_TEXT_BYTES / 1024 / 1024)} MB at most`],
  ['Format-counts.md', `within ${en(NODE_RADIUS_M)} m`],
  ['Format-signal-plans.md', `| from ${en(CYCLE_RANGE_S[0])} to ${en(CYCLE_RANGE_S[1])} |`],
  ['Format-signal-plans.md', `| from ${en(MAIN_GREEN_RANGE_PCT[0])} to ${en(MAIN_GREEN_RANGE_PCT[1])} |`],
  ['Format-signal-plans.md', `within ${en(SIGNAL_MATCH_M)} m`],
  ['Format-GTFS.md', `within ${en(STOP_SNAP_M)} m of a street, and ${pctEn(SHARE_NEAR_STOPS)} of the line's stops`],
  // Scenarios and reports
  ['Scenarios-and-reports.md', `cycle length (from ${en(CYCLE_RANGE_S[0])} to ${en(CYCLE_RANGE_S[1])} s), share of green given to the main road (from ${en(MAIN_GREEN_RANGE_PCT[0])} to ${en(MAIN_GREEN_RANGE_PCT[1])}%)`],
  // FAQ and glossary
  ['FAQ-and-glossary.md', `up to ${en(MAX_ITERATIONS)} assignment iterations`],
  ['FAQ-and-glossary.md', `Each signal starts from a ${en(DEFAULT_CYCLE_S)} s cycle`],
  ['FAQ-and-glossary.md', `for example ${en(rc.residential.capacityPerLane)} vehicles per hour on a residential street`],
  ['FAQ-and-glossary.md', `a model at 150 cars for 100 counted gives a GEH of ${en(geh(150, 100), 1)}`],
  ['FAQ-and-glossary.md', `reaches ${pctEn(CONGESTED_VC)} of its capacity`],
  ['FAQ-and-glossary.md', `a truck or a bus is ${en(TRUCK_PCE)} in Trafficity`],
]

describe('valeurs citées dans le Wiki', () => {
  const pages = new Map<string, string>()
  const lire = (page: string) => {
    if (!pages.has(page)) pages.set(page, readFileSync(join(import.meta.dirname, page), 'utf8'))
    return pages.get(page)!
  }

  it.each(citations)('%s : « %s »', (page, texte) => {
    expect(lire(page)).toContain(texte)
  })

  it('cites trucks and buses at the same weight, as the engine counts them', () => {
    expect(TRUCK_PCE).toBe(BUS_PCE)
  })

  it('formats numbers the French way', () => {
    expect(fr(1800)).toBe('1 800')
    expect(fr(-0.8)).toBe('−0,8')
    expect(fr(16.67)).toBe('16,67')
    expect(pct(0.06)).toBe('6 %')
  })

  it('formats numbers the English way', () => {
    expect(en(1800)).toBe('1,800')
    expect(en(-0.8)).toBe('−0.8')
    expect(en(16.67)).toBe('16.67')
    expect(pctEn(0.06)).toBe('6%')
  })
})
