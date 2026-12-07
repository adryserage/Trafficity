/** Demo build (Vercel): `VITE_DEMO=1` at build time. The desktop app never sets it. */
export const isDemo = () => import.meta.env.VITE_DEMO === '1'

export const DEMO_MAX_SECTORS = 10

export const DEMO_LIMIT_MESSAGE = `Démo : ${DEMO_MAX_SECTORS} secteurs au plus. Retirez un secteur pour en importer un autre, ou installez l’application de bureau.`
