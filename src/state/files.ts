import { parseProject, PROJECT_FILE_EXTENSION, serializeProject, serializeUnreadable } from './projectFile'
import type { Project } from './store'

const FILTERS = [{ name: 'Projet Trafficity', extensions: [PROJECT_FILE_EXTENSION] }]

export const inTauri = () => '__TAURI_INTERNALS__' in window

/** Saves the project to a file. Returns false when the user cancels. */
export async function saveProjectFile(project: Project): Promise<boolean> {
  return writeFile(serializeProject(project), `projet.${PROJECT_FILE_EXTENSION}`)
}

/** Saves to a file the saved project that could not be read. Returns false when the user cancels. */
export async function saveUnreadableFile(project: unknown): Promise<boolean> {
  return writeFile(serializeUnreadable(project), `projet-illisible.${PROJECT_FILE_EXTENSION}`)
}

/** Desktop: native dialog. Browser: download. */
async function writeFile(text: string, name: string): Promise<boolean> {
  if (inTauri()) {
    const [{ save }, { writeTextFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')])
    const path = await save({ defaultPath: name, filters: FILTERS })
    if (!path) return false
    await writeTextFile(path, text)
    return true
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  URL.revokeObjectURL(url)
  return true
}

/** Opens a project file. Desktop: native dialog. Browser: file picker. Returns null when the user cancels. */
export async function openProjectFile(): Promise<Project | null> {
  if (inTauri()) {
    const [{ open }, { readTextFile }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/plugin-fs')])
    const path = await open({ multiple: false, filters: FILTERS })
    return path ? parseProject(await readTextFile(path)) : null
  }
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: `.${PROJECT_FILE_EXTENSION},application/json` })
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return resolve(null)
      resolve(file.text().then(parseProject))
    }
    input.oncancel = () => resolve(null)
    input.click()
  })
}

const REPLACE_MESSAGE = 'Ouvrir ce projet remplace le travail en cours, qui sera perdu s\'il n\'est pas enregistré dans un fichier. Continuer ?'

/** Asks before the current work is replaced. Desktop: native dialog. Browser: window.confirm. */
export async function confirmReplace(): Promise<boolean> {
  if (inTauri()) {
    const { ask } = await import('@tauri-apps/plugin-dialog')
    return ask(REPLACE_MESSAGE, { title: 'Remplacer le projet en cours ?', kind: 'warning', okLabel: 'Remplacer', cancelLabel: 'Annuler' })
  }
  return window.confirm(REPLACE_MESSAGE)
}

const RESET_MESSAGE = 'Tout réinitialiser efface les secteurs, les scénarios et les hypothèses du projet en cours. Le travail non enregistré dans un fichier sera perdu. Continuer ?'

/** Asks before the whole project is cleared. Desktop: native dialog. Browser: window.confirm. */
export async function confirmReset(): Promise<boolean> {
  if (inTauri()) {
    const { ask } = await import('@tauri-apps/plugin-dialog')
    return ask(RESET_MESSAGE, { title: 'Tout réinitialiser ?', kind: 'warning', okLabel: 'Tout réinitialiser', cancelLabel: 'Annuler' })
  }
  return window.confirm(RESET_MESSAGE)
}
