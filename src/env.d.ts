/** App version from package.json, injected by Vite (`define` in vite.config.ts). */
declare const __APP_VERSION__: string

interface ImportMetaEnv {
  /** `1` in the web demo build. */
  readonly VITE_DEMO?: string
  /** OpenPanel API address, web demo only (set in Vercel). */
  readonly VITE_OPENPANEL_API_URL?: string
  /** OpenPanel project Client ID, web demo only (set in Vercel). */
  readonly VITE_OPENPANEL_CLIENT_ID?: string
}
