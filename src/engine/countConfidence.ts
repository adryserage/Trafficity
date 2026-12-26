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

export function countConfidence(site: CountSite, rule: CountConfidenceParams, now: Date): CountConfidence {
  const day = [site.provenance?.date, site.date].find((d) => d !== undefined && isDay(d))
  // A year alone counts from its middle.
  const taken = day !== undefined ? yearOf(Date.parse(day)) : site.year !== null ? site.year + 0.5 : null
  const ageFactor = taken === null ? rule.undatedFactor : 0.5 ** (Math.max(0, yearOf(now.getTime()) - taken) / rule.halfLifeYears)
  const method = site.provenance?.method ?? 'inconnue'
  const score = rule.source[site.source] * rule.method[method] * ageFactor
  const level = score >= rule.high ? 'élevée' : score >= rule.medium ? 'moyenne' : 'faible'
  return {
    source: SOURCE_LABEL[site.source],
    date: day ?? (site.year !== null ? String(site.year) : 'date inconnue'),
    method: method === 'inconnue' ? method : METHOD_LABEL[method],
    score,
    level,
    // Rounded down, so that a score just under a threshold never shows as reaching it. The margin absorbs 0.57 * 100 = 56.99…
    text: `${level} (${Math.floor(score * 100 + 1e-9)} %)`,
  }
}
