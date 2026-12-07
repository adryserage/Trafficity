import fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  check: vi.fn(),
  ask: vi.fn(),
  message: vi.fn(),
  relaunch: vi.fn(),
  install: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-updater', () => ({ check: m.check }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: m.ask, message: m.message }))
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: m.relaunch }))

const { checkForUpdate } = await import('./updater')

describe('checkForUpdate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
  })

  it('does nothing in the browser', async () => {
    vi.stubGlobal('window', {})
    expect(await checkForUpdate(true)).toBe('unavailable')
    expect(m.check).not.toHaveBeenCalled()
  })

  it('stays silent at startup when up to date', async () => {
    m.check.mockResolvedValue(null)
    expect(await checkForUpdate(false)).toBe('none')
    expect(m.message).not.toHaveBeenCalled()
  })

  it('says so when up to date after a manual check', async () => {
    m.check.mockResolvedValue(null)
    expect(await checkForUpdate(true)).toBe('none')
    expect(m.message).toHaveBeenCalledOnce()
  })

  it('names the proposed version and installs nothing without confirmation', async () => {
    m.check.mockResolvedValue({ version: '1.2.0', downloadAndInstall: m.install })
    m.ask.mockResolvedValue(false)
    expect(await checkForUpdate(false)).toBe('declined')
    expect(m.ask.mock.calls[0][0]).toContain('1.2.0')
    expect(m.install).not.toHaveBeenCalled()
    expect(m.relaunch).not.toHaveBeenCalled()
  })

  it('downloads, installs and relaunches once confirmed', async () => {
    m.check.mockResolvedValue({ version: '1.2.0', downloadAndInstall: m.install })
    m.ask.mockResolvedValue(true)
    expect(await checkForUpdate(false)).toBe('installed')
    expect(m.install).toHaveBeenCalledOnce()
    expect(m.relaunch).toHaveBeenCalledOnce()
  })

  it('ignores a network error at startup', async () => {
    m.check.mockRejectedValue(new Error('réseau'))
    expect(await checkForUpdate(false)).toBe('error')
    expect(m.message).not.toHaveBeenCalled()
  })

  it('shows a network error after a manual check', async () => {
    m.check.mockRejectedValue(new Error('réseau'))
    expect(await checkForUpdate(true)).toBe('error')
    expect(m.message.mock.calls[0][0]).toContain('réseau')
  })

  it('does not relaunch when the signature check fails', async () => {
    m.check.mockResolvedValue({ version: '1.2.0', downloadAndInstall: m.install })
    m.ask.mockResolvedValue(true)
    m.install.mockRejectedValue(new Error('signature invalide'))
    expect(await checkForUpdate(true)).toBe('error')
    expect(m.relaunch).not.toHaveBeenCalled()
  })

  // Messages of tauri-plugin-updater 2.x (TargetNotFound, TargetsNotFound); invoke rejects with a string.
  const missing = [
    'the platform `linux-x86_64` was not found in the response `platforms` object',
    'None of the fallback platforms `["darwin-aarch64-app", "darwin-aarch64"]` were found in the response `platforms` object',
  ]

  it('treats a platform missing from latest.json as up to date after a manual check', async () => {
    for (const err of missing) {
      vi.clearAllMocks()
      m.check.mockRejectedValue(err)
      expect(await checkForUpdate(true)).toBe('none')
      expect(m.message).toHaveBeenCalledOnce()
      expect(m.message.mock.calls[0][0]).toBe('Trafficity est à jour.')
    }
  })

  it('stays silent at startup when the platform is missing from latest.json', async () => {
    m.check.mockRejectedValue(new Error(missing[0]))
    expect(await checkForUpdate(false)).toBe('none')
    expect(m.message).not.toHaveBeenCalled()
  })

  it('answers up to date for any platform missing from latest.json', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z0-9_-]+$/), fc.boolean(), fc.boolean(), async (target, asError, manual) => {
        vi.clearAllMocks()
        const err = `the platform \`${target}\` was not found in the response \`platforms\` object`
        m.check.mockRejectedValue(asError ? new Error(err) : err)
        expect(await checkForUpdate(manual)).toBe('none')
        expect(m.message.mock.calls.map((c) => c[0])).toEqual(manual ? ['Trafficity est à jour.'] : [])
      }),
    )
  })

  type Reply = { kind: 'none' } | { kind: 'missing'; err: string } | { kind: 'error'; err: string } | { kind: 'update'; version: string; yes: boolean }
  const reply: fc.Arbitrary<Reply> = fc.oneof(
    fc.constant({ kind: 'none' as const }),
    fc.constantFrom(...missing).map((err) => ({ kind: 'missing' as const, err })),
    fc.string().map((err) => ({ kind: 'error' as const, err })),
    fc.record({ kind: fc.constant('update' as const), version: fc.string(), yes: fc.boolean() }),
  )
  const setup = (r: Reply) => {
    vi.clearAllMocks()
    m.install.mockResolvedValue(undefined)
    if (r.kind === 'none') m.check.mockResolvedValue(null)
    else if (r.kind === 'update') {
      m.check.mockResolvedValue({ version: r.version, downloadAndInstall: m.install })
      m.ask.mockResolvedValue(r.yes)
    } else m.check.mockRejectedValue(r.err)
  }

  it('never shows a message at startup, whatever check() answers', async () => {
    await fc.assert(
      fc.asyncProperty(reply, async (r) => {
        setup(r)
        await checkForUpdate(false)
        expect(m.message).not.toHaveBeenCalled()
      }),
    )
  })

  it('installs and relaunches only after a yes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.boolean(), fc.boolean(), async (version, yes, manual) => {
        setup({ kind: 'update', version, yes })
        expect(await checkForUpdate(manual)).toBe(yes ? 'installed' : 'declined')
        expect(m.install).toHaveBeenCalledTimes(yes ? 1 : 0)
        expect(m.relaunch).toHaveBeenCalledTimes(yes ? 1 : 0)
      }),
    )
  })

  it('keeps every other error as an error, with a message only when manual', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string().filter((s) => !s.includes('`platforms` object')),
        fc.boolean(),
        fc.boolean(),
        async (err, asError, manual) => {
          vi.clearAllMocks()
          m.check.mockRejectedValue(asError ? new Error(err) : err)
          expect(await checkForUpdate(manual)).toBe('error')
          expect(m.message).toHaveBeenCalledTimes(manual ? 1 : 0)
        },
      ),
    )
  })
})
