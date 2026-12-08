import { describe, expect, it } from "vitest";
import type { ScenarioNetwork } from "./graph";
import { parseSignalPlans, planSignalEdits } from "./signalPlans";

// Two signals about 220 m apart, in a sector around Montréal.
const net = {
  bbox: [-73.61, 45.49, -73.59, 45.51],
  nodes: [
    { lon: -73.6, lat: 45.5 },
    { lon: -73.6, lat: 45.502 },
  ],
  nodeRefs: [10, 11],
  signals: [
    { node: 0, cycleS: 90, mainGreenShare: 0.5, source: "osm" },
    { node: 1, cycleS: 90, mainGreenShare: 0.5, source: "montreal" },
  ],
} as unknown as ScenarioNetwork;

const H = "longitude,latitude,cycle_s,vert_principal_pct\n";

describe("plans de feux", () => {
  it("une ligne valide devient une modification du feu", () => {
    const r = planSignalEdits(net, `${H}-73.6,45.5,100,60\n`);
    expect(r.edits).toEqual([
      {
        kind: "signal",
        node: 10,
        cycleS: 100,
        mainGreenShare: 0.6,
        leftPhaseShare: 0,
      },
    ]);
    expect(r.updated).toBe(1);
  });

  it("garde la gauche protégée réglée à la main sur le feu", () => {
    const withLeft = {
      ...net,
      signals: [
        {
          node: 0,
          cycleS: 90,
          mainGreenShare: 0.5,
          leftPhaseShare: 0.2,
          source: "osm",
        },
      ],
    } as unknown as ScenarioNetwork;
    const r = planSignalEdits(withLeft, `${H}-73.6,45.5,100,60\n`);
    expect(r.edits).toEqual([
      {
        kind: "signal",
        node: 10,
        cycleS: 100,
        mainGreenShare: 0.6,
        leftPhaseShare: 0.2,
      },
    ]);
  });

  it("accepte le point-virgule, la virgule décimale, int_no et les en-têtes en majuscules", () => {
    const r = planSignalEdits(
      net,
      "INT_NO;Longitude;Latitude;CYCLE_S;Vert_Principal_Pct\n7;-73,6;45,502;80;35,5\n",
    );
    expect(r.edits).toEqual([
      {
        kind: "signal",
        node: 11,
        cycleS: 80,
        mainGreenShare: 0.355,
        leftPhaseShare: 0,
      },
    ]);
  });

  it("ignore les lignes hors bornes ou illisibles et les compte", () => {
    const r = parseSignalPlans(
      `${H}-73.6,45.5,39,50\n-73.6,45.5,151,50\n-73.6,45.5,90,19\n-73.6,45.5,90,81\n-73.6,45.5,abc,50\n-73.6,45.5,90\n-73.6,45.5,40,80\n`,
    );
    expect(r.outOfRange).toBe(4);
    expect(r.unreadable).toBe(2);
    expect(r.rows).toHaveLength(1);
  });

  it("ignore un point sans feu à moins de 30 m", () => {
    const r = planSignalEdits(net, `${H}-73.6,45.501,90,50\n`);
    expect(r.edits).toEqual([]);
    expect(r.noSignal).toBe(1);
  });

  it("la dernière ligne gagne pour un même feu", () => {
    const r = planSignalEdits(
      net,
      `${H}-73.6,45.5,60,40\n-73.60005,45.5,120,70\n`,
    );
    expect(r.edits).toEqual([
      {
        kind: "signal",
        node: 10,
        cycleS: 120,
        mainGreenShare: 0.7,
        leftPhaseShare: 0,
      },
    ]);
    expect(r.updated).toBe(1);
  });

  it("refuse un fichier sans les colonnes attendues", () => {
    expect(() => parseSignalPlans("a,b\n1,2\n")).toThrow(/Colonnes attendues/);
  });
});

describe("plans de feux : fichier vide ou blanc", () => {
  it.each(["", "   ", "\n\n", " \t\r\n  \n", "\r", "\uFEFF", "\uFEFF\r\n"])(
    "répond que le fichier est vide : %j",
    (text) => {
      expect(() => parseSignalPlans(text)).toThrow("Le fichier est vide.");
    },
  );
});
