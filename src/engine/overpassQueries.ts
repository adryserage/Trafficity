/**
 * Overpass QL for one 1 km cell, shared by the app (`osm.ts`) and the OSM proxy (`services/osm-proxy/`).
 * No imports, so Node can load it directly: both sides build exactly the same queries.
 */
export type Bbox = [number, number, number, number]

const header = ([w, s, e, n]: Bbox) => `[out:json][timeout:90][bbox:${s},${w},${n},${e}];`

/** What the simulation needs first: streets, cycle paths, signals, stop and yield signs, and turn restrictions. bbox is [w, s, e, n]. */
export function streetsQuery(bbox: Bbox): string {
  return `${header(bbox)}
way["highway"];
out body geom;
node["highway"~"^(traffic_signals|stop|crossing|give_way)$"];
out body;
(
  node["traffic_calming"];
  node["railway"="level_crossing"];
);
out body;
relation["type"="restriction"];
out body;`
}

/** What refines it afterwards: buildings, shops and offices, car parks, bus routes. */
export function contextQuery(bbox: Bbox): string {
  return `${header(bbox)}
way["building"];
out body geom;
way["landuse"];
out body geom;
(
  node["shop"];
  node["office"];
);
out skel;
node["amenity"];
out body;
node["highway"="bus_stop"];
out body;
way["amenity"="parking"];
out body geom;
relation["route"~"^(bus|trolleybus|tram)$"];
out body;`
}
