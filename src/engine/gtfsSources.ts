/** A transit agency whose GTFS feed the OSM proxy downloads once a day. No import: Node loads this file as is. */
export interface GtfsAgencySource {
  /** `/^[a-z0-9-]{1,32}$/`, unique. */
  id: string
  /** Name to cite. */
  name: string
  /** Notice the licence asks for, 300 characters at most. */
  attribution: string
  /** HTTPS address of the zip. */
  url: string
  /** Hosts the download may reach, redirect targets included. No wildcard. */
  hosts: string[]
  /** Largest zip accepted, counted while it downloads. */
  maxBytes: number
  /**
   * Values of the `network` or `operator` tag of its bus routes in OpenStreetMap, read in real answers of Overpass. A
   * line with one of them gets the timetables of this agency only. Compared without case, `’` read as `'`.
   */
  osmNetworks?: string[]
}

const MB = 1_048_576
const EXO = 'https://exo.quebec/uploads/ressources-telechargeables/a-propos/donnees-ouvertes'
const EXO_ATTRIBUTION = 'Données ouvertes d’exo, licence CC BY 4.0.'

/**
 * The 10 bus sectors of exo, by the folder of their feed, with their `network` values in OpenStreetMap. Its `trains` feed
 * is left out: it has no bus line. `EXO`, the `operator` of every sector, names none of them.
 */
const EXO_SECTORS: [folder: string, name: string, osmNetworks: string[]][] = [
  ['citcrc', 'Chambly-Richelieu-Carignan', ['exo-Chambly-Richelieu-Carignan']],
  ['citla', 'Laurentides', ['exo-Laurentides', 'exo-des-Laurentides']],
  ['citpi', 'La Presqu’Île', ["exo-La Presqu'île"]],
  ['citso', 'Sud-Ouest', ['exo-Sud-Ouest', 'CITSO']],
  ['citsv', 'Sorel-Varennes', ['exo-Sorel-Varennes']],
  ['citvr', 'Vallée du Richelieu', ['exo-Vallée du Richelieu', 'eVR']],
  ['lrrs', 'Le Richelain et Roussillon', ['exo-Le Richelain', 'exo-Roussillon', 'exo-Rousillon']],
  ['mrclasso', 'L’Assomption', ["exo-L'Assomption"]],
  ['mrclm', 'Terrebonne-Mascouche', ['exo-Terrebonne-Mascouche']],
  ['omitsju', 'Sainte-Julie', ['exo-Sainte-Julie']],
]

/** Feeds read by the proxy. Addresses, redirect targets and sizes checked by hand on each agency's server. */
export const GTFS_SOURCES: readonly GtfsAgencySource[] = [
  {
    id: 'stm',
    name: 'Société de transport de Montréal (STM)',
    attribution: 'Données ouvertes de la Société de transport de Montréal (STM), licence CC BY 4.0.',
    url: 'https://www.stm.info/sites/default/files/gtfs/gtfs_stm.zip',
    hosts: ['www.stm.info'],
    maxBytes: 150 * MB,
    osmNetworks: ['STM'],
  },
  {
    id: 'rtc',
    name: 'Réseau de transport de la Capitale (RTC)',
    attribution: 'Contient de l’information publique du Réseau de transport de la Capitale, licence CC BY 4.0.',
    url: 'https://cdn.rtcquebec.ca/Site_Internet/DonneesOuvertes/googletransit.zip',
    hosts: ['cdn.rtcquebec.ca'],
    maxBytes: 80 * MB,
    osmNetworks: ['RTC', 'Réseau de transport de la Capitale'],
  },
  {
    id: 'rtl',
    name: 'Réseau de transport de Longueuil (RTL)',
    attribution: 'Source des données : Réseau de transport de Longueuil (RTL). Données fournies telles quelles, sans garantie.',
    url: 'https://www.rtl-longueuil.qc.ca/transit/latestfeed/RTL.zip',
    hosts: ['www.rtl-longueuil.qc.ca', 'old.rtl-longueuil.qc.ca'],
    maxBytes: 32 * MB,
    osmNetworks: ['RTL', 'Réseau de transport de Longueuil'],
  },
  {
    id: 'stl',
    name: 'Société de transport de Laval (STL)',
    attribution: 'Données ouvertes de la Société de transport de Laval (STL), licence CC BY 4.0.',
    url: 'https://www.stlaval.ca/datas/opendata/GTF_STL.zip',
    hosts: ['www.stlaval.ca', 'stlaval.ca'],
    maxBytes: 32 * MB,
    osmNetworks: ['STL'],
  },
  ...EXO_SECTORS.map(([folder, name, osmNetworks]) => ({
    id: `exo-${folder}`,
    name: `exo ${name}`,
    attribution: EXO_ATTRIBUTION,
    url: `${EXO}/${folder}/google_transit.zip`,
    hosts: ['exo.quebec'],
    maxBytes: 16 * MB,
    osmNetworks,
  })),
]
