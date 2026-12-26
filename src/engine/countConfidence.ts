// How far to trust a count, from its age, its method and its source. Shown next to the count; nothing in the calculation reads it.
import { isDay, METHOD_LABEL } from './communityCounts'
import type { CountConfidenceParams, CountSite } from './types'

export const SOURCE_LABEL: Record<CountSite['source'], string> = { montreal: 'Ville de Montréal', mtmd: 'MTMD', csv: 'Fichier importé', communaute: 'Communauté' }

export const CONFIDENCE_FORMULA = 'poids de la source × poids de la méthode × 0,5^(âge en années / demi-vie)'

/** Label of each number of the rule, by its path in `CountConfidenceParams`. The panel and the report share them. */
export const CONFIDENCE_LABELS: Record<string, string> = {
  halfLifeYears: 'Demi-vie d’un comptage (ans)',
  undatedFactor: 'Facteur d’âge d’un comptage sans date (0 à 1)',
  ...Object.fromEntries(Object.entries(SOURCE_LABEL).map(([source, label]) => [`source.${source}`, `Poids de la source : ${label} (0 à 1)`])),
  ...Object.fromEntries(Object.entries({ ...METHOD_LABEL, inconnue: 'inconnue' }).map(([method, label]) => [`method.${method}`, `Poids de la méthode : ${label} (0 à 1)`])),
  high: 'Seuil de la confiance élevée (0 à 1)',
  medium: 'Seuil de la confiance moyenne (0 à 1)',
}

export interface CountConfidence {
  source: string
  /** AAAA-MM-JJ, else the year alone, else « date inconnue ». */
  date: string
  method: string
  /** From 0 to 1. */
  score: number
  level: 'élevée' | 'moyenne' | 'faible'
  /** The level with its score, « élevée (81 %) ». */
  text: string
}

const YEAR_MS = 365.2425 * 24 * 3600 * 1000
/** Position of an instant on the line of years. Computed, not read from a calendar: a saved year can be any number. */
const yearOf = (ms: number) => 1970 + ms / YEAR_MS

/** Day of a count when one is readable, and its year: that of the day, else the one saved alone. */
export function countDate(site: CountSite): { day: string | null; year: number | null } {
  const day = [site.provenance?.date, site.date].find((d) => d !== undefined && isDay(d)) ?? null
  return { day, year: day === null ? site.year : Number(day.slice(0, 4)) }
}

/** Absorbs the rounding of the product, a few units of machine precision and in proportion to the score: 0.6 × 0.75 gives 0.44999999999999996 and reaches a threshold of 0.45; 0.57 × 100 gives 56.99… and shows 57. A score really under a threshold stays under it. */
const ROUNDING = 1 + 4 * Number.EPSILON

export function countConfidence(site: CountSite, rule: CountConfidenceParams, now: Date): CountConfidence {
  const { day, year } = countDate(site)
  // A year alone counts from its middle.
  const taken = day !== null ? yearOf(Date.parse(day)) : year !== null ? year + 0.5 : null
  const ageFactor = taken === null ? rule.undatedFactor : 0.5 ** (Math.max(0, yearOf(now.getTime()) - taken) / rule.halfLifeYears)
  const method = site.provenance?.method ?? 'inconnue'
  const score = rule.source[site.source] * rule.method[method] * ageFactor
  const reached = score * ROUNDING
  const level = reached >= rule.high ? 'élevée' : reached >= rule.medium ? 'moyenne' : 'faible'
  return {
    source: SOURCE_LABEL[site.source],
    date: day ?? (year !== null ? String(year) : 'date inconnue'),
    method: method === 'inconnue' ? method : METHOD_LABEL[method],
    score,
    level,
    // Rounded down, so that a score just under a threshold never shows as reaching it.
    text: `${level} (${Math.floor(reached * 100)} %)`,
  }
}
