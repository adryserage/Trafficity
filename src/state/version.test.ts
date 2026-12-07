import { describe, expect, it } from 'vitest'
import { checkForUpdate, compareVersions, parseVersion, RELEASES_PAGE } from './version'

const reply = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('compareVersions', () => {
  it('orders versions', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('0.1.0', '0.1.1')).toBeLessThan(0)
  })

  it('ignores a leading v', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('v1.2.4', 'v1.2.3')).toBeGreaterThan(0)
  })

  it('compares two-digit parts as numbers', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
    expect(compareVersions('0.0.9', '0.0.10')).toBeLessThan(0)
  })

  it('rejects text that is not a version', () => {
    expect(parseVersion('nightly')).toBeNull()
    expect(compareVersions('1.2', '1.2.0')).toBeNull()
  })
})

describe('checkForUpdate', () => {
  it('announces a newer release with its page', async () => {
    const url = `${RELEASES_PAGE}tag/v0.2.0`
    expect(await checkForUpdate('0.1.0', reply(200, { tag_name: 'v0.2.0', html_url: url }))).toEqual({ kind: 'newer', version: '0.2.0', url })
  })

  it('says up to date for the same or an older release', async () => {
    expect(await checkForUpdate('0.2.0', reply(200, { tag_name: 'v0.2.0' }))).toEqual({ kind: 'latest' })
    expect(await checkForUpdate('0.3.0', reply(200, { tag_name: 'v0.2.0' }))).toEqual({ kind: 'latest' })
  })

  it('treats no published release (404) as up to date', async () => {
    expect(await checkForUpdate('0.1.0', reply(404, { message: 'Not Found' }))).toEqual({ kind: 'latest' })
  })

  it('builds the page from the tag and ignores the html_url of the reply', async () => {
    const page = `${RELEASES_PAGE}tag/v0.2.0`
    for (const html_url of ['https://example.com/evil', `${RELEASES_PAGE}../../autre/depot`, `${RELEASES_PAGE}%2e%2e/%2e%2e/autre/depot`]) {
      const status = await checkForUpdate('0.1.0', reply(200, { tag_name: 'v0.2.0', html_url }))
      expect(status).toEqual({ kind: 'newer', version: '0.2.0', url: page })
      if (status.kind === 'newer') expect(new URL(status.url).pathname).toBe('/adryserage/Trafficity/releases/tag/v0.2.0')
    }
  })

  it('keeps a tag without a leading v as GitHub names it', async () => {
    expect(await checkForUpdate('0.1.0', reply(200, { tag_name: '0.2.0' }))).toEqual({ kind: 'newer', version: '0.2.0', url: `${RELEASES_PAGE}tag/0.2.0` })
  })

  it('gives unknown when the request fails, without throwing', async () => {
    const offline = (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    expect(await checkForUpdate('0.1.0', offline)).toEqual({ kind: 'unknown' })
    expect(await checkForUpdate('0.1.0', reply(403, { message: 'rate limit' }))).toEqual({ kind: 'unknown' })
    expect(await checkForUpdate('0.1.0', reply(200, { tag_name: 'nightly' }))).toEqual({ kind: 'unknown' })
  })

  it('gives unknown when GitHub does not answer in time', async () => {
    const hang = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as unknown as typeof fetch
    expect(await checkForUpdate('0.1.0', hang, 10)).toEqual({ kind: 'unknown' })
  })
})
