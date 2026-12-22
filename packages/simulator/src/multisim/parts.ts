import type { CircuitElement } from "../element";
import { Ground, NetLabel } from "../elements/connectors";
import { OpAmp } from "../elements/op-amp";
import { Capacitor, Inductor, Resistor } from "../elements/passive";
import { Bjt, Jfet, Mosfet } from "../elements/semiconductors";
import { Rail, VoltageSource } from "../elements/sources";
import { distance, interpolate, type Point } from "../geometry";

/** A line through points, or a circle, that draws a part's body. */
export type Stroke =
  | { kind: "line"; points: readonly Point[] }
  | { kind: "circle"; center: Point; radius: number };

/** One pin of a part. The template refers to it as `%t` and its name. */
export type Pin = {
  name: string;
  at: Point;
  /** Where its lead meets the body. */
  lead: Point;
};

/** A value Multisim's properties dialog edits; the template reads it as `#1`, `#3`, … */
export type Param = {
  value: number;
  unit: string;
  /** Shown beside a source; other parts have a dialog that chooses for itself. */
  isShown?: boolean;
};

/** What a part looks like in Multisim and the SPICE text it stands for. */
export type Part = {
  role: "part" | "ground" | "connector";
  /** Multisim's names for the group and family it belongs to. */
  group: string;
  family: string;
  /** Multisim's number for the kind of part. */
  code: number;
  /** Multisim's number for its properties dialog. */
  dialog: number;
  /**
   * The SPICE lines Multisim writes for it: `%p` is its designator, `%t1` the net on
   * pin 1 and `#1` its first parameter.
   */
  template: string;
  params: readonly Param[];
  pins: readonly Pin[];
  strokes: readonly Stroke[];
  /** The value shown beside it, such as `1kΩ`. */
  value: string;
};

/** The dialog of parts known by their model, whose family Multisim shows as the value. */
const MODEL_DIALOG = 46;

const LEAK_RESISTANCE = 1 / 1e-8; // The engine's MOSFET and JFET channel leakage.

function line(...points: Point[]): Stroke {
  return { kind: "line", points };
}

/** Places a body of `length` in the middle of a two-post part, as the editor draws it. */
function bodyEnds({ start, end }: CircuitElement, length: number) {
  const total = distance(start, end) || 1;
  const fraction = Math.min(length / total, 1);

  return [
    interpolate(start, end, (1 - fraction) / 2),
    interpolate(start, end, (1 + fraction) / 2),
  ] as const;
}

/** An arrowhead's two sides, pointing at `tip` from the side of `from`. */
function arrow(tip: Point, from: Point): Stroke {
  const along = Math.min(1, 6 / (distance(tip, from) || 1));

  return line(
    interpolate(tip, from, along, 3.5),
    tip,
    interpolate(tip, from, along, -3.5),
  );
}

/** The pins of a two-post part, numbered from its first post. */
function twoPins(element: CircuitElement, a: Point, b: Point): Pin[] {
  return [
    { name: "1", at: element.start, lead: a },
    { name: "2", at: element.end, lead: b },
  ];
}

/** The value text without its space, as Multisim writes `1kΩ`. */
function shownValue(element: CircuitElement) {
  return element.valueLabel().replaceAll(" ", "");
}

function resistorPart(element: Resistor): Part {
  const [a, b] = bodyEnds(element, 32);

  const zigzag = [1, 3, 5, 7, 9, 11].map((step, index) =>
    interpolate(a, b, step / 12, index % 2 === 0 ? 6 : -6),
  );

  return {
    role: "part",
    group: "RESISTOR",
    family: "RESISTOR_VIRTUAL",
    code: 200,
    dialog: 29,
    template: "r%p %t1 %t2 #1",
    params: [
      { value: element.resistance, unit: "Ohm" },
      { value: 0, unit: "%" },
      { value: 27, unit: " Deg.C" },
      { value: 0, unit: " p/Deg.C" },
      { value: 0, unit: " p/Deg.C" },
      { value: 27, unit: " Deg.C" },
    ],
    pins: twoPins(element, a, b),
    strokes: [line(a, ...zigzag, b)],
    value: shownValue(element),
  };
}

/** The template of a two-pin part with `series` ohms in line with its first pin. */
function withSeries(letter: string, series: number) {
  return series > 0
    ? `rs%p %t1 inner%p ${series}\n${letter}%p inner%p %t2 #1`
    : `${letter}%p %t1 %t2 #1`;
}

function capacitorPart(element: Capacitor): Part {
  const [a, b] = bodyEnds(element, 8);

  return {
    role: "part",
    group: "CAPACITOR",
    family: "CAPACITOR_VIRTUAL",
    code: 204,
    dialog: 31,
    template: withSeries("c", element.esr),
    params: [
      { value: element.plates.capacitance, unit: "F" },
      { value: 0, unit: "%" },
      { value: 0, unit: "V" },
    ],
    pins: twoPins(element, a, b),
    strokes: [
      line(interpolate(a, b, 0, 12), interpolate(a, b, 0, -12)),
      line(interpolate(a, b, 1, 12), interpolate(a, b, 1, -12)),
    ],
    value: shownValue(element),
  };
}

function inductorPart(element: Inductor): Part {
  const [a, b] = bodyEnds(element, 32);
  const radius = distance(a, b) / 8;
  const steps = 32;

  // Four half circles, as one line.
  const coil = Array.from({ length: steps + 1 }, (_, step) => {
    const turn = Math.min(Math.floor((step * 4) / steps), 3);
    const angle = Math.PI * ((step * 4) / steps - turn);

    return interpolate(
      a,
      b,
      (turn + (1 - Math.cos(angle)) / 2) / 4,
      radius * Math.sin(angle),
    );
  });

  return {
    role: "part",
    group: "INDUCTOR",
    family: "INDUCTOR_VIRTUAL",
    code: 208,
    dialog: 30,
    template: withSeries("l", element.dcr),
    params: [
      { value: element.inductance, unit: "H" },
      { value: 0, unit: "%" },
      { value: 0, unit: "A" },
    ],
    pins: twoPins(element, a, b),
    strokes: [line(...coil)],
    value: shownValue(element),
  };
}

/** The share of a period a pulse source spends on an edge the engine draws as instant. */
const EDGE = 1e-4;

/** The shortest flat top; SPICE takes 0 to mean the whole run. */
const FLAT = 1e-6;

/**
 * A waveform as SPICE's pulse, with its times in periods. SPICE takes no negative delay,
 * so a phase starts at the level the wave has then and moves the next edge. A triangle or
 * sawtooth that starts partway up instead waits at its low level for its next period.
 */
function pulseTiming(element: VoltageSource) {
  const { waveform, amplitude, bias, phase, dutyCycle } = element;
  const high = bias + amplitude;
  const low = waveform === "pulse" ? bias : bias - amplitude;
  const turns = phase / (2 * Math.PI);
  const start = turns - Math.floor(turns);
  const delay = start > 0 ? 1 - start : 0;
  const ramp = { from: low, to: high, delay, width: FLAT };

  if (waveform === "triangle") {
    return { ...ramp, rise: 0.5 - FLAT, fall: 0.5 - FLAT };
  }

  if (waveform === "sawtooth") {
    return { ...ramp, rise: 1 - EDGE, fall: EDGE - 2 * FLAT };
  }

  const edges = { rise: EDGE, fall: EDGE };

  // SPICE has no pulse that is always on or always off, so both levels match.
  if (dutyCycle <= 2 * EDGE || dutyCycle >= 1 - 2 * EDGE) {
    const level = dutyCycle < 0.5 ? low : high;

    return { ...edges, from: level, to: level, delay: 0, width: 0.5 };
  }

  return start > 0 && start < dutyCycle
    ? {
        ...edges,
        from: high,
        to: low,
        delay: dutyCycle - start,
        width: 1 - dutyCycle - EDGE,
      }
    : { ...edges, from: low, to: high, delay, width: dutyCycle - EDGE };
}

/** The distortion analysis settings at the end of every source's dialog, all unused. */
const DISTORTION: readonly Param[] = ["V", "", "V", "", ""].map((unit) => ({
  value: 0,
  unit,
}));

/** A source's family, values and what follows its two nets in SPICE. */
function sourceModel(element: VoltageSource) {
  const { waveform, amplitude, bias, frequency, phase } = element;

  if (waveform === "dc") {
    return {
      group: "POWER_SOURCES",
      family: "DC_POWER",
      code: 112,
      dialog: 6,
      tail: "dc #1 ac #3 #5",
      params: [
        { value: amplitude + bias, unit: "V", isShown: true },
        { value: 0, unit: "V" },
        { value: 0, unit: "" },
        ...DISTORTION,
      ],
    };
  }

  if (waveform === "sine") {
    const degrees = (phase * 180) / Math.PI;

    return {
      group: "SIGNAL_VOLTAGE_SOURCES",
      family: "AC_VOLTAGE",
      code: 108,
      dialog: 2,
      tail: "dc #3 ac #13 #15 sin(#3 #1 #5 #7 #9 #11)",
      params: [
        { value: amplitude, unit: "V", isShown: true },
        { value: bias, unit: "V" },
        { value: frequency, unit: "Hz", isShown: true },
        { value: 0, unit: "sec" },
        { value: 0, unit: "" },
        { value: degrees, unit: "" },
        { value: amplitude, unit: "V" },
        { value: degrees, unit: "" },
        ...DISTORTION,
      ],
    };
  }

  const period = 1 / frequency;
  const { from, to, delay, rise, fall, width } = pulseTiming(element);

  return {
    group: "SIGNAL_VOLTAGE_SOURCES",
    family: "PULSE_VOLTAGE",
    code: 130,
    dialog: 18,
    tail: `dc ${bias} ac #15 #17 pulse(#1 #3 #5 #7 #9 #11 #13)`,
    params: [
      { value: from, unit: "V", isShown: true },
      { value: to, unit: "V", isShown: true },
      { value: delay * period, unit: "sec" },
      { value: rise * period, unit: "sec" },
      { value: fall * period, unit: "sec" },
      { value: width * period, unit: "sec" },
      { value: period, unit: "sec", isShown: true },
      { value: 0, unit: "V" },
      { value: 0, unit: "" },
      ...DISTORTION,
    ],
  };
}

/** Returns a source's SPICE lines between two nets, its internal resistance included. */
function sourceTemplate(
  positive: string,
  negative: string,
  { seriesResistance }: VoltageSource,
  tail: string,
) {
  return seriesResistance > 0
    ? `v%p inner%p ${negative} ${tail}\nrs%p inner%p ${positive} ${seriesResistance}`
    : `v%p ${positive} ${negative} ${tail}`;
}

/** The waveform drawn inside a source's circle, left to right. */
function waveformGlyph({ waveform }: VoltageSource, center: Point): Stroke {
  const at = (x: number, y: number) => ({ x: center.x + x, y: center.y + y });

  switch (waveform) {
    case "square":
    case "pulse":
      return line(
        at(-9, 5),
        at(-9, -5),
        at(0, -5),
        at(0, 5),
        at(9, 5),
        at(9, -5),
      );
    case "triangle":
      return line(at(-9, 5), at(-3, -5), at(3, 5), at(9, -5));
    case "sawtooth":
      return line(at(-9, 5), at(0, -5), at(0, 5), at(9, -5));
    default:
      return line(
        ...Array.from({ length: 17 }, (_, step) =>
          at(-9 + (step * 18) / 16, -6 * Math.sin((step * Math.PI) / 8)),
        ),
      );
  }
}

function sourcePart(element: VoltageSource): Part {
  const { tail, ...model } = sourceModel(element);
  const isDc = element.waveform === "dc";
  const [a, b] = bodyEnds(element, isDc ? 8 : 32);
  const center = interpolate(a, b, 0.5);

  // Multisim's sources have their positive terminal on pin 1; Falstad's on the second.
  const pins = [
    { name: "1", at: element.end, lead: b },
    { name: "2", at: element.start, lead: a },
  ];

  const plus = interpolate(b, element.end, 0, 10);

  const mark = isDc
    ? { x: plus.x + (b.x - a.x) * 0.6, y: plus.y + (b.y - a.y) * 0.6 }
    : interpolate(b, element.end, 0.3, 7);

  const plusSign = [
    line({ x: mark.x - 3, y: mark.y }, { x: mark.x + 3, y: mark.y }),
    line({ x: mark.x, y: mark.y - 3 }, { x: mark.x, y: mark.y + 3 }),
  ];

  const body: Stroke[] = isDc
    ? [
        line(interpolate(a, b, 0, 6), interpolate(a, b, 0, -6)),
        line(interpolate(a, b, 1, 14), interpolate(a, b, 1, -14)),
      ]
    : [
        { kind: "circle", center, radius: distance(a, b) / 2 },
        waveformGlyph(element, center),
      ];

  return {
    role: "part",
    ...model,
    template: sourceTemplate("%t1", "%t2", element, tail),
    pins,
    strokes: [...body, ...plusSign],
    value: shownValue(element),
  };
}

/** A rail: a source whose other terminal is ground, drawn as a bar at its tip. */
function railPart(element: Rail): Part {
  const { tail, ...model } = sourceModel(element);
  const tip = interpolate(element.start, element.end, 0.6);

  return {
    role: "part",
    ...model,
    template: sourceTemplate("%t1", "0", element, tail),
    pins: [{ name: "1", at: element.start, lead: tip }],
    strokes: [
      line(
        interpolate(element.start, element.end, 0.6, 8),
        interpolate(element.start, element.end, 0.6, -8),
      ),
    ],
    value: shownValue(element),
  };
}

function groundPart({ start, end }: Ground): Part {
  const length = distance(start, end) || 1;

  return {
    role: "ground",
    group: "POWER_SOURCES",
    family: "GROUND",
    code: 102,
    dialog: 12,
    template: "",
    params: [],
    pins: [{ name: "1", at: start, lead: end }],
    strokes: [10, 6, 2].map((half, index) => {
      const along = 1 + (index * 5) / length;

      return line(
        interpolate(start, end, along, half),
        interpolate(start, end, along, -half),
      );
    }),
    value: "",
  };
}

function connectorPart({ start, end, text }: NetLabel): Part {
  const at = (x: number, y: number) => ({ x: end.x + x, y: end.y + y });

  return {
    role: "connector",
    group: "",
    family: "",
    code: 5859,
    dialog: 91,
    template: "",
    params: [],
    pins: [{ name: "Dummy_VR_Pin", at: start, lead: end }],
    strokes: [line(at(-3, 0), at(0, -3), at(3, 0), at(0, 3), at(-3, 0))],
    value: text,
  };
}

/** The bodies of the transistor symbols, as the editor draws them. */
function transistorFrame(element: CircuitElement, outPost: Point) {
  const { start, end } = element;
  const length = distance(start, end) || 1;
  const axis = { x: (end.x - start.x) / length, y: (end.y - start.y) / length };
  const span = distance(end, outPost) || 1;

  const side = {
    x: (outPost.x - end.x) / span,
    y: (outPost.y - end.y) / span,
  };

  return (along: number, out = 0): Point => ({
    x: end.x + axis.x * along + side.x * out,
    y: end.y + axis.y * along + side.y * out,
  });
}

function bjtPart(element: Bjt): Part {
  const [base = element.start, collector = base, emitter = base] =
    element.posts();

  const at = transistorFrame(element, collector);
  const isNpn = element.polarity === 1;
  const { is, bf, br, nf, vaf, cje, cjc } = element.params.values;
  const emitterBar = at(-12, -2.5);
  const emitterBend = at(0, -9);
  // Capacitances that stay constant, as the engine's do.
  const early = vaf ? ` vaf=${vaf}` : "";

  return {
    role: "part",
    group: isNpn ? "BJT_NPN" : "BJT_PNP",
    family: element.valueLabel() || "BJT",
    code: 330,
    dialog: MODEL_DIALOG,
    template: `q%p %tC %tB %tE model%p\n.model model%p ${isNpn ? "npn" : "pnp"}(is=${is} bf=${bf} br=${br} nf=${nf}${early} cje=${cje} cjc=${cjc} mje=0 mjc=0)`,
    params: [],
    pins: [
      { name: "B", at: base, lead: at(-12) },
      { name: "C", at: collector, lead: at(0, 9) },
      { name: "E", at: emitter, lead: emitterBend },
    ],
    strokes: [
      line(at(-12, 9), at(-12, -9)),
      line(at(-12, 2.5), at(0, 9)),
      line(emitterBar, emitterBend),
      isNpn
        ? arrow(interpolate(emitterBar, emitterBend, 0.8), emitterBar)
        : arrow(interpolate(emitterBar, emitterBend, 0.3), emitterBend),
    ],
    value: shownValue(element),
  };
}

/**
 * The subcircuit around a FET: its drain resistance, constant gate capacitances and the
 * engine's channel leakage, which SPICE's own FET models lack.
 */
function fetSubcircuit(element: Mosfet, device: string, model: string) {
  const { rd = 0, cgs = 0, cgd = 0 } = element.params.values;
  const drain = rd > 0 ? "i" : "d";

  return [
    "x%p %tD %tG %tS fet%p",
    ".subckt fet%p d g s",
    `${device.replaceAll("%d", drain)} chan`,
    `.model chan ${model}`,
    ...(rd > 0 ? [`rd d i ${rd}`] : []),
    ...(cgs > 0 ? [`cgs g s ${cgs}`] : []),
    ...(cgd > 0 ? [`cgd g ${drain} ${cgd}`] : []),
    `rleak ${drain} s ${LEAK_RESISTANCE}`,
    ".ends",
  ].join("\n");
}

function mosfetPart(element: Mosfet): Part {
  const [gate = element.start, source = gate, drain = gate] = element.posts();
  const at = transistorFrame(element, drain);
  const isN = element.polarity === 1;
  const { vto = 0, kp, lambda } = element.params.values;
  const body = at(-12);

  return {
    role: "part",
    group: isN ? "MOS_ENH_N" : "MOS_ENH_P",
    family: element.valueLabel() || "MOSFET",
    code: isN ? 358 : 360,
    dialog: MODEL_DIALOG,
    // Equal width and length, since `kp` already holds their ratio. The tiny saturation
    // current leaves out the body diode, which the engine does not model.
    template: fetSubcircuit(
      element,
      "m1 %d g s s",
      `${isN ? "nmos" : "pmos"}(level=1 vto=${vto * element.polarity} kp=${kp} lambda=${lambda} is=1e-30)`,
    ).replace(/^(m1 .*)$/mu, "$1 w=100u l=100u"),
    params: [],
    pins: [
      { name: "G", at: gate, lead: at(-16) },
      { name: "S", at: source, lead: at(0, -9) },
      { name: "D", at: drain, lead: at(0, 9) },
    ],
    strokes: [
      line(at(-16, 11), at(-16, -11)),
      line(at(-12, 6.5), at(-12, 11)),
      line(at(-12, -2.5), at(-12, 2.5)),
      line(at(-12, -11), at(-12, -6.5)),
      line(at(-12, 9), at(0, 9)),
      line(at(-12, -9), at(0, -9)),
      line(body, at(0), at(0, -9)),
      isN ? arrow(body, at(0)) : arrow(at(-2), body),
    ],
    value: shownValue(element),
  };
}

function jfetPart(element: Jfet): Part {
  const [gate = element.start, source = gate, drain = gate] = element.posts();
  const at = transistorFrame(element, drain);
  const isN = element.polarity === 1;
  const { vto = 0, beta, lambda, is } = element.params.values;
  const channel = at(-12);

  return {
    role: "part",
    group: isN ? "JFET_N" : "JFET_P",
    family: element.valueLabel() || "JFET",
    code: isN ? 358 : 360,
    dialog: MODEL_DIALOG,
    // SPICE writes the pinch-off voltage as negative for both polarities.
    template: fetSubcircuit(
      element,
      "j1 %d g s",
      `${isN ? "njf" : "pjf"}(vto=${-vto} beta=${beta} lambda=${lambda} is=${is})`,
    ),
    params: [],
    pins: [
      { name: "G", at: gate, lead: channel },
      { name: "S", at: source, lead: at(0, -9) },
      { name: "D", at: drain, lead: at(0, 9) },
    ],
    strokes: [
      line(at(-12, 11), at(-12, -11)),
      line(at(-12, 9), at(0, 9)),
      line(at(-12, -9), at(0, -9)),
      isN ? arrow(channel, at(-20)) : arrow(at(-21), channel),
    ],
    value: shownValue(element),
  };
}

/** Resistance of the exported op-amp's pole node, in ohms. */
const POLE_RESISTANCE = 1e6;

/** Thermal voltage at SPICE's 27 °C, in volts. */
const THERMAL_VOLTAGE = 0.025865;

/**
 * The engine's op-amp in SPICE. A pair of diodes shares a tail current as the inputs
 * differ, which gives the engine's tanh curve and slew limit. It feeds the pole's
 * resistance and capacitor, two more diodes keep that node within the output swing, and
 * the output follows it through the output resistance. SPICE finds the operating point
 * with diodes, but often not with the same curve written as an expression.
 */
function opAmpTemplate(element: OpAmp) {
  const {
    gain = 0,
    gbw = 0,
    slew = 0,
    rin = 0,
    rout = 0,
    vos = 0,
    vmax = 0,
    vmin = 0,
    dropHigh = 0,
    dropLow = 0,
  } = element.params.values;

  const swing = Math.max(Math.abs(vmax), Math.abs(vmin), 1);

  const capacitance =
    gbw > 0 ? gain / (2 * Math.PI * gbw * POLE_RESISTANCE) : 0;

  const maxCurrent =
    slew > 0 && gbw > 0
      ? slew * 1e6 * capacitance
      : (swing * gain) / POLE_RESISTANCE;

  const inputScale =
    (gain / (maxCurrent * POLE_RESISTANCE)) * 2 * THERMAL_VOLTAGE;

  const supplies = element.hasSupplyPosts;
  const middle = `(v(vcc)-${dropHigh}+v(vee)+${dropLow})/2`;

  const limits = supplies
    ? [
        `bhigh high 0 v=max(v(vcc)-${dropHigh},${middle})`,
        `blow low 0 v=min(v(vee)+${dropLow},${middle})`,
      ]
    : [`vhigh high 0 ${vmax}`, `vlow low 0 ${vmin}`];

  return [
    `x%p %tIN+ %tIN- %tOUT ${supplies ? "%tVS+ %tVS- " : ""}opamp%p`,
    `.subckt opamp%p p n out${supplies ? " vcc vee" : ""}`,
    ...limits,
    `ein x offset p n ${inputScale}`,
    `voffset offset 0 ${vos * inputScale}`,
    "d1 x tail pair",
    "vsense 0 a 0",
    "d2 a tail pair",
    `itail tail 0 ${2 * maxCurrent}`,
    `ihalf 0 pole ${maxCurrent}`,
    "fstage pole 0 vsense 1",
    ".model pair d(is=1e-14)",
    `rpole pole 0 ${POLE_RESISTANCE}`,
    ...(capacitance > 0 ? [`cpole pole 0 ${capacitance}`] : []),
    "dhigh pole high limit",
    "dlow low pole limit",
    ".model limit d(is=1e-14 n=0.01)",
    ...(rin > 0 ? [`rin p n ${rin}`] : []),
    rout > 0
      ? `eout drive 0 pole 0 1\nrout drive out ${rout}`
      : "eout out 0 pole 0 1",
    ".ends",
  ].join("\n");
}

function opAmpPart(element: OpAmp): Part {
  const { start, end } = element;

  const [inverting = start, nonInverting = start, output = end, vcc, vee] =
    element.posts();

  const length = distance(start, end) || 1;
  const back = interpolate(start, end, 16 / length);
  const tip = interpolate(start, end, 1 - 16 / length);

  /** Where an input's lead meets the back of the triangle. */
  const lead = (post: Point) => ({
    x: back.x + post.x - start.x,
    y: back.y + post.y - start.y,
  });

  const pins: Pin[] = [
    { name: "IN-", at: inverting, lead: lead(inverting) },
    { name: "IN+", at: nonInverting, lead: lead(nonInverting) },
    { name: "OUT", at: output, lead: tip },
  ];

  if (vcc && vee) {
    const [vccEnd, veeEnd] = element.supplyLeadEnds();

    pins.push(
      { name: "VS+", at: vcc, lead: vccEnd },
      { name: "VS-", at: vee, lead: veeEnd },
    );
  }

  const corners = element.bodyOutline();
  const minus = interpolate(lead(inverting), tip, 0.14);
  const plus = interpolate(lead(nonInverting), tip, 0.14);

  const horizontal = ({ x, y }: Point) =>
    line({ x: x - 3, y }, { x: x + 3, y });

  return {
    role: "part",
    group: "OPAMP",
    family: element.valueLabel() || "OPAMP",
    code: 500,
    dialog: MODEL_DIALOG,
    template: opAmpTemplate(element),
    params: [],
    pins,
    strokes: [
      line(...corners, ...corners.slice(0, 1)),
      horizontal(minus),
      horizontal(plus),
      line({ x: plus.x, y: plus.y - 3 }, { x: plus.x, y: plus.y + 3 }),
    ],
    value: shownValue(element),
  };
}

/** Returns `element` as a Multisim part; null for elements the export leaves out. */
export function multisimPart(element: CircuitElement): Part | null {
  // Compared by kind, since a variable resistor is a kind of resistor too.
  if (element instanceof Resistor && element.kind === "resistor") {
    return resistorPart(element);
  }

  if (element instanceof Capacitor) {
    return capacitorPart(element);
  }

  if (element instanceof Inductor) {
    return inductorPart(element);
  }

  if (element instanceof Rail) {
    return railPart(element);
  }

  if (element instanceof VoltageSource) {
    return sourcePart(element);
  }

  if (element instanceof Ground) {
    return groundPart(element);
  }

  if (element instanceof NetLabel) {
    return connectorPart(element);
  }

  if (element instanceof OpAmp) {
    return opAmpPart(element);
  }

  if (element instanceof Bjt) {
    return bjtPart(element);
  }

  if (element instanceof Jfet) {
    return jfetPart(element);
  }

  return element instanceof Mosfet ? mosfetPart(element) : null;
}
