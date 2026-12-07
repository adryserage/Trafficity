import { beforeEach, describe, expect, it, vi } from 'vitest'

const files = vi.hoisted(() => ({ openProjectFile: vi.fn(), saveProjectFile: vi.fn(), confirmReplace: vi.fn() }))
vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
vi.mock('./files', () => files)
vi.mock('../sim/client', () => ({ simulationClient: {} }))


const { openProject } = await import('./actions')
const { useStore } = await import('./store')
const { parseProject, serializeProject } = await import('./projectFile')
const { groupId } = await import('./group')
const { tileBbox } = await import('./tiles')
import type { Project } from './store'

const opened = { sectors: [], activeId: null, params: useStore.getState().params, calibrate: false } as unknown as Project
const sector = { id: 'a', network: { contextLoaded: true } } as never

describe('openProject', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    files.openProjectFile.mockResolvedValue(opened)
    useStore.setState({ sectors: [], activeId: null, runs: {} })
  })

  it('asks before replacing work in progress and keeps it on refusal', async () => {
    useStore.setState({ sectors: [sector], activeId: 'a' })
    files.confirmReplace.mockResolvedValue(false)
    await openProject()
    expect(files.confirmReplace).toHaveBeenCalledOnce()
    expect(useStore.getState().sectors).toHaveLength(1)
  })

  it('replaces the work once confirmed', async () => {
    useStore.setState({ sectors: [sector], activeId: 'a' })
    files.confirmReplace.mockResolvedValue(true)
    await openProject()
    expect(useStore.getState().sectors).toHaveLength(0)
  })

  it('does not ask when there is nothing to lose', async () => {
    await openProject()
    expect(files.confirmReplace).not.toHaveBeenCalled()
  })

  it('leaves the store untouched when the file is rejected', async () => {
    useStore.setState({ sectors: [sector], activeId: 'a' })
    files.openProjectFile.mockRejectedValue(new Error('Secteur 1 : réseau illisible.'))
    await openProject()
    expect(files.confirmReplace).not.toHaveBeenCalled()
    expect(useStore.getState().sectors).toHaveLength(1)
    expect(useStore.getState().job).toEqual({ kind: 'failed', message: 'Secteur 1 : réseau illisible.' })
  })

  describe('with a group of sectors', () => {
    const network = { nodes: [], signals: [], stops: [], turnBans: [], segments: [], buildings: [], activityPoints: [], transitLines: [], bbox: [0, 0, 1, 1], importedAt: '2026-12-07', contextLoaded: true }
    const sectorAt = (x: number) => ({ id: `${x}:2`, name: `Rue ${x}`, tile: { x, y: 2 }, network, edits: [], sites: [] })
    const members = ['1:2', '2:2']
    const group = { ...sectorAt(1), id: groupId(members), name: 'Groupe', members, notices: [], network: { ...network, cells: [tileBbox({ x: 1, y: 2 }), tileBbox({ x: 2, y: 2 })] } }
    const text = (sectors: unknown[]) => serializeProject({ ...opened, sectors, groups: [group], activeId: '1:2' } as unknown as Project)

    it('opens the groups of the file', async () => {
      files.openProjectFile.mockImplementation(async () => parseProject(text([sectorAt(1), sectorAt(2)])))
      useStore.setState({ groupSelection: ['a'] })
      await openProject()
      expect(useStore.getState()).toMatchObject({ groups: [group], groupSelection: [], activeId: '1:2' })
    })

    it('refuses a file whose group lacks one of its sectors, names the group, and keeps the work', async () => {
      useStore.setState({ sectors: [sector], groups: [], activeId: 'a' })
      files.openProjectFile.mockImplementation(async () => parseProject(text([sectorAt(1)])))
      await openProject()
      expect(useStore.getState()).toMatchObject({ sectors: [sector], groups: [], job: { kind: 'failed', message: 'Groupe 1 : secteur membre absent du projet (2:2).' } })
    })
  })
})
