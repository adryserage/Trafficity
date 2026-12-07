const inTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export type UpdateOutcome = 'unavailable' | 'none' | 'declined' | 'installed' | 'error'

/** Errors of tauri-plugin-updater (TargetNotFound, TargetsNotFound) when latest.json has no entry for this platform. */
const PLATFORM_MISSING = /platform `[^`]*` was not found in the response `platforms` object|None of the fallback platforms .* were found in the response `platforms` object/

const isPlatformMissing = (e: unknown) => PLATFORM_MISSING.test(e instanceof Error ? e.message : String(e))

/**
 * Looks for a newer desktop version, asks before installing it, then restarts the app.
 * `manual` is true when the user clicked the button: only then are "up to date" and network errors reported.
 * The browser version has no updater and returns 'unavailable' without showing anything.
 */
export async function checkForUpdate(manual: boolean): Promise<UpdateOutcome> {
  if (!inTauri()) return 'unavailable'
  const { ask, message } = await import('@tauri-apps/plugin-dialog')
  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    const update = await check().catch((e: unknown) => {
      if (isPlatformMissing(e)) return null
      throw e
    })
    if (!update) {
      if (manual) await message('Trafficity est à jour.', { title: 'Mise à jour' })
      return 'none'
    }
    const yes = await ask(`La version ${update.version} de Trafficity est disponible. Installer maintenant ? L'application se relancera ensuite.`, {
      title: 'Mise à jour disponible',
      okLabel: 'Installer',
      cancelLabel: 'Plus tard',
    })
    if (!yes) return 'declined'
    await update.downloadAndInstall()
    const { relaunch } = await import('@tauri-apps/plugin-process')
    await relaunch()
    return 'installed'
  } catch (e) {
    if (manual) await message(`Impossible de vérifier ou d'installer la mise à jour : ${e instanceof Error ? e.message : String(e)}`, { title: 'Mise à jour', kind: 'error' })
    return 'error'
  }
}
