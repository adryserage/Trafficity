import { provenanceLabel } from '../engine/communityCounts'
import { countConfidence, countDate } from '../engine/countConfidence'
import type { ApproachFit, Compass, CountConfidenceParams, CountSite, SiteFit } from '../engine/types'
import { escapeHtml } from './format'

const DIRECTION_LABEL: Record<Compass, string> = { N: 'vers le nord', S: 'vers le sud', E: 'vers l’est', W: 'vers l’ouest' }

function approachText(approaches: ApproachFit[], hour: number): string {
  const parts = approaches.flatMap((a) => {
    const observed = a.observed?.[hour]
    const geh = a.geh?.[hour]
    if (observed == null || geh == null) return []
    return [`${DIRECTION_LABEL[a.direction]} ${observed} comptés, ${Math.round(a.model[hour])} modèle, GEH ${geh.toFixed(1)}`]
  })
  return parts.length > 0 ? ` Par approche : ${parts.join(' ; ')}.` : ''
}

/** Who counted, where to check it, when and how: shown for every community count. */
export function provenanceText(site: CountSite): string {
  return site.provenance ? ` ${provenanceLabel(site.provenance).replace(/^s/, 'S')}.` : ''
}

/** The popup of a count site: its source, its fit, its date and its confidence. GEH under 5 is the usual acceptance threshold for an hourly volume; above 10 the model needs work. */
export function siteQuality(site: CountSite, fit: SiteFit | undefined, hour: number, rule: CountConfidenceParams, now: Date): { color: string; text: string; geh: number | null } {
  const { source, date, text: confidence } = countConfidence(site, rule, now)
  const year = countDate(site).year ?? ''
  const about = `${provenanceText(site)} ${date === 'date inconnue' ? 'Date inconnue' : `Date : ${date}`}. Confiance : ${confidence}.`
  if (!fit || !fit.matched || !fit.model) {
    return { color: '#9aa4a7', text: `${source}. Aucune rue du modèle à moins de 60 m.${about}`, geh: null }
  }
  if (site.daily !== null) {
    const model = Math.round(fit.model.car.reduce((a, b) => a + b, 0))
    const gap = Math.round(((model - site.daily) / site.daily) * 100)
    return {
      color: Math.abs(gap) <= 15 ? '#0aac23' : Math.abs(gap) <= 30 ? '#fbb315' : '#dc3c3d',
      text: `${source}, DJMA ${year} : ${site.daily.toLocaleString('fr-CA')} véh./jour. Modèle : ${model.toLocaleString('fr-CA')}${Number.isFinite(gap) ? ` (${gap > 0 ? '+' : ''}${gap} %)` : ''}.${about}`,
      geh: null,
    }
  }
  const observed = site.hourly.car?.[hour] ?? null
  const model = Math.round(fit.model.car[hour])
  if (observed === null) return { color: '#9aa4a7', text: `${source}. Pas de comptage à ${hour} h. Modèle : ${model} véh./h.${about}`, geh: null }
  const geh = fit.geh?.[hour] ?? null
  const verdict = geh === null ? '' : geh < 5 ? 'écart acceptable' : geh < 10 ? 'écart à surveiller' : 'écart trop grand'
  return {
    color: geh === null ? '#9aa4a7' : geh < 5 ? '#0aac23' : geh < 10 ? '#fbb315' : '#dc3c3d',
    text: `${source} ${year}, ${hour} h : ${observed} véh. comptés, ${model} dans le modèle. GEH ${geh?.toFixed(1) ?? 'n/d'}, ${verdict}.${approachText(fit.approaches, hour)}${about}`,
    geh,
  }
}

/** Popup HTML of a count site. The name and the quality text carry contributor text (community provenance), so both are escaped. */
export function siteTipHtml(site: CountSite, quality: { text: string }): string {
  return `<strong>${escapeHtml(site.name)}</strong><div>${escapeHtml(quality.text)}</div>`
}
