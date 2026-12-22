import { describe, expect, test } from "bun:test";

import { createElement } from "../src/circuit";
import { OpAmp } from "../src/elements/op-amp";
import { EXAMPLES } from "../src/examples";
import { exportMultisim } from "../src/multisim/export";

/** A circuit file from element lines, with the default settings line. */
function circuit(...lines: string[]) {
  return ["$ 1 0.000005 10.2 50 5 50", ...lines].join("\n");
}

/** Undoes the escapes of a string in the file, down to what Multisim shows. */
function readText(value: string) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, decimal) =>
      String.fromCodePoint(hex ? Number.parseInt(hex, 16) : Number(decimal)),
    )
    .replaceAll("&amp;", "&")
    .replace(/^&(?:ASC|UNI)/, "");
}

/** The SPICE template of every part in the export of a circuit, in file order. */
function templates(source: string) {
  const { text } = exportMultisim(source, "Test");

  return [...text.matchAll(/<CiaSpiceTmpltExprt[^>]* String="([^"]*)"/g)].map(
    ([, value = ""]) => readText(value).trim(),
  );
}

/** The parameters of the first part in the export of a circuit. */
function firstParams(source: string) {
  const { text } = exportMultisim(source, "Test");
  const list = /<CiaParamList.*?<doubles>(.*?)<\/doubles>/s.exec(text)?.[1];
  const values = [...(list ?? "").matchAll(/Value="([^"]*)"/g)];

  // A flag stands before every value.
  return values.flatMap(([, value], index) =>
    index % 2 === 1 ? [Number(value)] : [],
  );
}

const DIVIDER = circuit(
  "v 0 96 0 0 0 0 40 5 0 0 0.5",
  "r 0 0 96 0 0 1000",
  "r 96 0 96 96 0 3000",
  "w 96 96 0 96 0",
);

describe("Multisim export", () => {
  test.each(EXAMPLES.map(({ title, text }) => [title, text] as const))(
    "%s refers only to objects in the file",
    (title, source) => {
      const { text } = exportMultisim(source, title);

      const idsOf = (pattern: RegExp) =>
        new Set([...text.matchAll(pattern)].map(([, id]) => id));

      const written = idsOf(/<Item CiID="(\d+)" Class=/g);
      const used = idsOf(/<Item CiID="(\d+)"\/>/g);

      expect(used.size).toBeGreaterThan(0);
      expect([...used.difference(written)]).toEqual([]);
    },
  );

  test("lists the parts it leaves out", () => {
    const { leftOut } = exportMultisim(
      circuit("d 0 0 96 0 2 default", "r 96 0 96 96 0 1000"),
      "Test",
    );

    expect(leftOut).toHaveLength(1);
    expect(leftOut[0]).toContain("Diode");
  });

  test("gives a circuit without a ground the one the engine assumes", () => {
    const grounds = (source: string) =>
      exportMultisim(source, "Test").text.split("NI_EWB_NET_GLOBAL_GROUND")
        .length - 1;

    expect(grounds(DIVIDER)).toBe(1);
    expect(grounds(`${DIVIDER}\ng 0 96 0 112 0 0`)).toBe(1);
  });

  test("opens an empty circuit", () => {
    expect(exportMultisim(circuit(), "Test").text).toContain("CiCircuit");
  });

  test("starts a square wave with a phase at the level it has at 0 s", () => {
    // 5 V at 1 kHz and 90°: high for the last 0.25 ms of its half, then low for 0.5 ms.
    const [from, to, delay, rise, , width, period] = firstParams(
      circuit(
        `v 0 96 0 0 0 2 1000 5 0 ${Math.PI / 2} 0.5`,
        "r 0 0 0 96 0 1000",
        "g 0 96 0 112 0 0",
      ),
    );

    expect([from, to]).toEqual([5, -5]);
    expect(delay).toBeCloseTo(0.25e-3, 9);
    expect((rise ?? 0) + (width ?? 0)).toBeCloseTo(0.5e-3, 9);
    expect(period).toBeCloseTo(1e-3, 9);
  });

  test("names the pins of a transistor in its SPICE line", () => {
    const [line] = templates(
      circuit("t 0 0 48 0 0 1 0 0.6 100", "g 0 0 0 16 0 0"),
    );

    expect(line).toStartWith("q%p %tC %tB %tE ");
  });

  test("gives an op-amp its data sheet's bandwidth and slew rate", () => {
    const element = createElement("op-amp", 0, 0, 96, 0);

    if (!(element instanceof OpAmp)) {
      throw new Error("Expected an op-amp");
    }

    element.params.applyPreset("LM741");

    const [model = ""] = templates(circuit(element.dump()));

    const value = (name: string) =>
      Number(new RegExp(`^${name} .* (\\S+)$`, "m").exec(model)?.[1]);

    // Gain 200 000 over 1 MΩ falls to 1 at 1 MHz: C = 2e5 / (2π · 1e6 Hz · 1e6 Ω).
    expect(value("cpole")).toBeCloseTo(3.1831e-8, 12);
    // 0.5 V/µs through that capacitor takes 15.915 mA; the tail carries twice that.
    expect(value("ihalf")).toBeCloseTo(0.015915, 6);
    expect(value("itail")).toBeCloseTo(0.031831, 6);
  });
});
