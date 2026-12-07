/** App version from package.json, injected by Vite (`define` in vite.config.ts). */
declare const __APP_VERSION__: string

interface ImportMetaEnv {
  /** `1` in the web demo build. */
  readonly VITE_DEMO?: string
}
