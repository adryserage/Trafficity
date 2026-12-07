/** Short hash of a query text: changes whenever the query does. The app and the OSM proxy compute it the same way to spot a proxy running an older query. */
export const queryHash = (q: string): string => {
  let h = 2166136261
  for (let i = 0; i < q.length; i++) h = Math.imul(h ^ q.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36)
}

/** Response header in which the proxy gives the hash of the query it ran. */
export const QUERY_HASH_HEADER = 'x-query-hash'
