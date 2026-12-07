import { csvRows, pick } from "./counts";
import type { ScenarioNetwork } from "./graph";
import { LocalProjection } from "./geo";
import type { Edit } from "./types";

/** Same radius as the matching of signal points to intersections in `signalsAtIntersections`. */
export const SIGNAL_MATCH_M = 30;
export const CYCLE_RANGE_S = [40, 150] as const;
export const MAIN_GREEN_RANGE_PCT = [20, 80] as const;

export interface SignalPlanRow {
  lon: number;
  lat: number;
  cycleS: number;
  /** Share of usable green for the main axis, 0 to 1. */
  mainGreenShare: number;
}

export interface SignalPlanImport {
  edits: Edit[];
  /** Signals that got a plan. */
  updated: number;
  unreadable: number;
  outOfRange: number;
  noSignal: number;
}

const num = (value: string | undefined) => {
  const v = (value ?? "").trim().replace(",", ".");
  return v === "" ? NaN : Number(v);
};

/**
 * Reads a signal plan file: CSV with the columns longitude, latitude, cycle_s and vert_principal_pct
 * (`int_no` is accepted and ignored). Rows that cannot be read or fall outside the slider ranges are counted, not kept.
 */
export function parseSignalPlans(text: string): {
  rows: SignalPlanRow[];
  unreadable: number;
  outOfRange: number;
} {
  if (text.trim() === "") throw new Error("Le fichier est vide.");
  const { header, rows: lines } = csvRows(text);
  const lon = pick(header, ["longitude", "lon", "lng"]);
  const lat = pick(header, ["latitude", "lat"]);
  const cycle = pick(header, ["cycle_s"]);
  const green = pick(header, ["vert_principal_pct"]);
  if (lon < 0 || lat < 0 || cycle < 0 || green < 0) {
    throw new Error(
      "Colonnes attendues : longitude, latitude, cycle_s, vert_principal_pct. En option : int_no.",
    );
  }
  const rows: SignalPlanRow[] = [];
  let unreadable = 0;
  let outOfRange = 0;
  for (const line of lines) {
    const [lo, la, c, g] = [
      num(line[lon]),
      num(line[lat]),
      num(line[cycle]),
      num(line[green]),
    ];
    if (
      ![lo, la, c, g].every(Number.isFinite) ||
      Math.abs(la) > 90 ||
      Math.abs(lo) > 180
    ) {
      unreadable++;
      continue;
    }
    if (
      c < CYCLE_RANGE_S[0] ||
      c > CYCLE_RANGE_S[1] ||
      g < MAIN_GREEN_RANGE_PCT[0] ||
      g > MAIN_GREEN_RANGE_PCT[1]
    ) {
      outOfRange++;
      continue;
    }
    rows.push({ lon: lo, lat: la, cycleS: c, mainGreenShare: g / 100 });
  }
  return { rows, unreadable, outOfRange };
}

/** One `signal` edit per signal of the scenario that a row lands on (nearest within 30 m); the last row for a signal wins. */
export function planSignalEdits(
  net: ScenarioNetwork,
  text: string,
): SignalPlanImport {
  const { rows, unreadable, outOfRange } = parseSignalPlans(text);
  const proj = new LocalProjection(
    (net.bbox[0] + net.bbox[2]) / 2,
    (net.bbox[1] + net.bbox[3]) / 2,
  );
  const byNode = new Map<number, Edit>();
  let noSignal = 0;
  const signals = new Map(net.signals.map((s) => [s.node, s]));
  for (const row of rows) {
    let best = -1;
    let bestD = SIGNAL_MATCH_M;
    for (const s of net.signals) {
      const n = net.nodes[s.node];
      const d = Math.hypot(
        proj.x(n.lon) - proj.x(row.lon),
        proj.y(n.lat) - proj.y(row.lat),
      );
      if (d < bestD) {
        bestD = d;
        best = s.node;
      }
    }
    if (best === -1) {
      noSignal++;
      continue;
    }
    byNode.set(best, {
      kind: "signal",
      node: net.nodeRefs[best],
      cycleS: row.cycleS,
      mainGreenShare: row.mainGreenShare,
      leftPhaseShare: signals.get(best)?.leftPhaseShare ?? 0,
    });
  }
  return {
    edits: [...byNode.values()],
    updated: byNode.size,
    unreadable,
    outOfRange,
    noSignal,
  };
}
