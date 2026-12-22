import { Circuit } from "../circuit";
import { Ground, Wire } from "../elements/connectors";
import { type Point, pointKey } from "../geometry";
import { buildNetlist } from "../netlist";
import { multisimDocument, SMALLEST_SHEET } from "./document";
import { multisimPart, type Param, type Part, type Stroke } from "./parts";
import { routeWires, type WiredPin, type WireEnd } from "./wires";
import { object, text, xml } from "./xml";

/** Multisim pixels per schematic unit: 16 units, our grid, become two of its 9. */
const SCALE = 9 / 8;

/** Space around the drawing, a multiple of Multisim's grid. */
const MARGIN = 108;

/** Height of a line of text beside a part, and its distance from the body. */
const TEXT_HEIGHT = 15;

const TEXT_GAP = 6;

const BLACK = 0;

const WHITE = 16777215;

const RED = 255; // Colors are blue, green, red from the high byte down.

const BLUE = 16711680;

/** The attributes every drawn object carries. */
const DRAWN = {
  instID: 0,
  Stretchable: 1,
  Moveable: 1,
  LabelSelectable: 1,
  Selectable: 1,
  LockedPenColor: 0,
  LockedBrushColor: 0,
  Layer: 511,
};

const COLORS = { PenColor: BLACK, FgColor: BLACK, BgColor: WHITE };

function pen(color: number, width = 1) {
  return { "Pen-Style": 0, "Pen-Width": width, "Pen-Color": color };
}

function placedAt({ x, y }: Point) {
  return {
    "Transformer-M00": 1,
    "Transformer-M01": 0,
    "Transformer-M10": 0,
    "Transformer-M11": 1,
    "Transformer-M20": x,
    "Transformer-M21": y,
  };
}

const UNMOVED = placedAt({ x: 0, y: 0 });

function font(height: number, prefix = "Font", face = "Arial") {
  return {
    [`${prefix}-Height`]: height,
    [`${prefix}-Width`]: 0,
    [`${prefix}-Escapement`]: 0,
    [`${prefix}-Orientation`]: 0,
    [`${prefix}-Weight`]: 400,
    [`${prefix}-Italic`]: 0,
    [`${prefix}-Underline`]: 0,
    [`${prefix}-StrikeOut`]: 0,
    [`${prefix}-CharSet`]: 0,
    [`${prefix}-OutPrecision`]: 3,
    [`${prefix}-ClipPrecision`]: 2,
    [`${prefix}-Quality`]: 1,
    [`${prefix}-PitchAndFamily`]: 34,
    [`${prefix}-FaceName`]: text(face),
  };
}

/** Attributes of a symbol or pin that Multisim fills in for parts from its database. */
const UNSET_PART = {
  Container: 0,
  Type: "",
  ToolTip: "",
  Prompt: "",
  UserDefinedLabelPos: 1,
  LabelPos: 0,
  HorizLabelPos: 0,
};

const VARIANTS = [
  object(
    "CComponentVariantData",
    { DefaultNestedVariant: "", IncludeVariantByDefault: 1 },
    [
      xml("VariantNames", {}, xml("Item", { Value: text("Default1") })),
      xml(
        "VariantToNestedMap",
        {},
        xml(
          "Element",
          { Key: text("Default1") },
          xml("Item", { Value: text("Default1") }),
        ),
      ),
    ],
  ),
  xml("HiddenPins"),
];

/** Returns the net modifier a pin or wire carries, such as the ground symbol's. */
function electrical(modifier?: { name: string; value: string; guid: string }) {
  return xml(
    "ElectricalObject",
    { HiddenName: 0 },
    xml(
      "ModifierInfo",
      {},
      modifier &&
        xml(
          "Element",
          { NetModifier: text(modifier.name) },
          xml("Item", { Value: text(modifier.value), Guid: modifier.guid }),
        ),
    ),
  );
}

/** Writes a list of attribute slots, which Multisim tells apart by their position. */
function slots(count: number, filled: Readonly<Record<number, string>>) {
  return xml(
    "Attributes",
    {},
    Array.from({ length: count }, (_, index) => xml("Item", {}, filled[index])),
  );
}

function strings(values: readonly string[]) {
  return object(
    "CiaCollString",
    {},
    xml(
      "strings",
      {},
      values.map((value) => xml("Item", { Value: text(value) })),
    ),
  );
}

function double(value: number) {
  return object("CiaDOUBLE", { Double: value });
}

function string(value: string) {
  return object("CiaCString", { String: text(value) });
}

/** SPICE's multipliers, largest first. */
const MULTIPLIERS = [
  [1e6, "Meg"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "u"],
  [1e-9, "n"],
  [1e-12, "p"],
] as const;

/** Formats a value the way SPICE reads it, such as `4.7k` or `10Meg`, without rounding. */
function spiceValue(value: number) {
  const magnitude = Math.abs(value);

  const [multiplier, suffix] = MULTIPLIERS.find(
    ([size]) => magnitude >= size,
  ) ?? [1, ""];

  return `${Number((value / multiplier).toPrecision(12))}${suffix}`;
}

/** Writes a part's parameters: each takes two places, a flag and then its value. */
function paramList(params: readonly Param[]) {
  const values = params.flatMap(({ value }) => [0, value]);

  const list = (name: string, items: readonly (string | number)[]) =>
    xml(
      name,
      {},
      items.map((item) => xml("Item", { Value: item })),
    );

  return object("CiaParamList", {}, [
    list("doubles", values),
    list(
      "strings",
      params.map(() => text("Param")),
    ),
    list(
      "parameters",
      values.map((value) => text(spiceValue(value))),
    ),
    list(
      "paramindicators",
      values.map(() => 1),
    ),
  ]);
}

/** Collects the ids, GUIDs and XML of one document. */
class SheetWriter {
  readonly objects: string[] = [];
  readonly references: string[] = [];
  readonly elements: string[] = [];
  private lastId = 1000;
  private lastGuid = 0x1000;

  id() {
    this.lastId += 1;

    return this.lastId;
  }

  /** Returns an id that is unique in the document and the same on every export. */
  guid() {
    this.lastGuid += 1;

    return `{4C554E41-5350-4943-4500-${this.lastGuid.toString(16).toUpperCase().padStart(12, "0")}}`;
  }

  /** Writes a drawn object with the id others refer to it by. */
  drawn(
    name: string,
    attributes: Readonly<Record<string, string | number>>,
    children: readonly string[] = [],
    id = this.id(),
  ) {
    return xml(
      "Item",
      { ID: id, Class: name },
      object(name, { ...DRAWN, ...attributes }, children),
    );
  }
}

/** One part on its way into the document. */
type Placed = {
  part: Part;
  name: string;
  symbolId: number;
  componentId: number;
  pins: { id: number; portId: number; at: Point; node: number }[];
};

/** Hands out names that SPICE accepts and that no two parts or nets share. */
class NameList {
  private readonly taken = new Set<string>();

  constructor(reserved: readonly string[] = []) {
    for (const name of reserved) {
      this.taken.add(name);
    }
  }

  /** Returns `wanted` without spaces and symbols, numbered when it is taken. */
  claim(wanted: string) {
    const stem = wanted.replaceAll(/[^A-Za-z0-9_]/gu, "_") || "_";
    let name = stem;

    // SPICE ignores case, so R1 and r1 are the same name.
    for (let count = 2; this.taken.has(name.toLowerCase()); count += 1) {
      name = `${stem}_${count}`;
    }

    this.taken.add(name.toLowerCase());

    return name;
  }
}

/** The points a stroke covers, to frame it. */
function strokePoints(stroke: Stroke): readonly Point[] {
  if (stroke.kind === "line") {
    return stroke.points;
  }

  const { center, radius } = stroke;

  return [
    { x: center.x - radius, y: center.y - radius },
    { x: center.x + radius, y: center.y + radius },
  ];
}

/** Draws a part's body around `origin`, in sheet pixels. */
function drawStroke(
  sheet: SheetWriter,
  stroke: Stroke,
  toLocal: (point: Point) => Point,
  color: number,
) {
  if (stroke.kind === "circle") {
    const { x, y } = toLocal(stroke.center);
    const radius = Math.round(stroke.radius * SCALE);

    return sheet.drawn("CODEllipseComp", {
      CenterX: x,
      CenterY: y,
      Radius1: radius,
      Radius2: radius,
      "Brush-Style": 1,
      "Brush-Hatch": 0,
      ...COLORS,
      ...pen(color),
      ...UNMOVED,
      Hidden: 0,
    });
  }

  return sheet.drawn(
    "CODMultiLineComp",
    {
      ArrowAtSource: 0,
      ArrowAtTarget: 0,
      ...COLORS,
      ...pen(color),
      ...UNMOVED,
      Hidden: 0,
    },
    [
      xml(
        "Points",
        {},
        stroke.points.map((point) => {
          const { x, y } = toLocal(point);

          return xml("Item", { X: x, Y: y });
        }),
      ),
    ],
  );
}

/** Writes a part's name, value and an empty location beside its body. */
function drawLabels(
  sheet: SheetWriter,
  { part, name }: Placed,
  body: { left: number; top: number; right: number; bottom: number },
  isWide: boolean,
) {
  const lines =
    part.role === "ground"
      ? []
      : part.role === "connector"
        ? [part.value]
        : [name, part.value];

  // Beside a body with leads above and below; else the name above it, the value under.
  const middle = Math.round((body.left + body.right) / 2);
  const center = Math.round((body.top + body.bottom) / 2);

  const places = isWide
    ? [
        { x: middle, y: body.top - TEXT_GAP - TEXT_HEIGHT },
        { x: middle, y: body.bottom + TEXT_GAP },
      ]
    : [
        { x: body.right + TEXT_GAP, y: center - TEXT_HEIGHT },
        { x: body.right + TEXT_GAP, y: center },
      ];

  return ["Name", "Value", "Location"].map((role, index) =>
    sheet.drawn(`CIITSymTextComp${role}`, {
      Output: text(lines[index] ?? ""),
      ...COLORS,
      ...font(index === 0 ? 9 : 8),
      ...placedAt(places[index] ?? { x: 0, y: 0 }),
      Hidden: 0,
      HorizontalAlign: isWide ? 1 : 0,
      VerticalAlign: 0,
      KeepCurrentFont: 0,
    }),
  );
}

/** Writes a part's symbol: its body, labels and pins. */
function writeSymbol(
  sheet: SheetWriter,
  placed: Placed,
  toSheet: (point: Point) => Point,
  linksOf: ReadonlyMap<number, readonly number[]>,
) {
  const { part, name, symbolId, componentId, pins } = placed;
  const isConnector = part.role === "connector";
  const color = isConnector ? BLACK : BLUE;
  const origin = toSheet(pins[0]?.at ?? { x: 0, y: 0 });

  const toLocal = (point: Point) => {
    const { x, y } = toSheet(point);

    return { x: x - origin.x, y: y - origin.y };
  };

  const covered = part.strokes.flatMap(strokePoints).map(toLocal);

  const body = {
    left: Math.min(...covered.map(({ x }) => x)),
    top: Math.min(...covered.map(({ y }) => y)),
    right: Math.max(...covered.map(({ x }) => x)),
    bottom: Math.max(...covered.map(({ y }) => y)),
  };

  // A two-pin part that lies flat has room above and below; the rest have it beside them.
  const [first, second] = pins;

  const isWide =
    pins.length === 2 && first !== undefined && second !== undefined
      ? first.at.y === second.at.y
      : false;

  const children = [
    ...drawLabels(sheet, placed, body, isWide),
    sheet.drawn("CIITSymbolBorderRect", {
      pt0X: body.left,
      pt0Y: body.top,
      pt1X: body.right,
      pt1Y: body.bottom,
      ...UNMOVED,
      Hidden: 0,
    }),
    ...part.strokes.map((stroke) => drawStroke(sheet, stroke, toLocal, color)),
    ...part.pins.map((pin, index) => {
      const at = toLocal(pin.at);
      const lead = toLocal(pin.lead);
      const { id = 0, portId = 0 } = pins[index] ?? {};
      const number = isConnector ? "" : String(index + 1);

      const modifier =
        part.role === "ground"
          ? { name: "NI_EWB_NET_GLOBAL_GROUND", value: "0", guid: sheet.guid() }
          : isConnector
            ? { name: "NI_EWB_NET_VIRTUAL", value: name, guid: sheet.guid() }
            : undefined;

      const labels =
        part.role === "part"
          ? [
              sheet.drawn("CIITPinSymTextCompName", {
                Output: text(pin.name),
                Rotation: 0,
                Position: 0,
                ...font(7),
                ...font(-9, "FontOriginal"),
                ...placedAt(lead),
                Hidden: 0,
                HorizontalAlign: 0,
                VerticalAlign: 1,
              }),
              sheet.drawn("CIITPinSymTextCompNumber", {
                Output: text(number),
                Rotation: 0,
                Position: 0,
                ...font(5),
                ...placedAt(at),
                Hidden: 0,
              }),
            ]
          : [];

      return sheet.drawn(
        "CIITPinSymbolComp",
        {
          Stretchable: 0,
          "Brush-Style": 1,
          "Brush-Hatch": 0,
          ...COLORS,
          ...font(-13),
          ...pen(RED),
          ...UNMOVED,
          Hidden: 0,
          ...UNSET_PART,
          PinName: text(pin.name),
          PinNumber: text(number),
          ShowName: 0,
          ShowNameUser: 2,
          ShowNumber: 0,
          ShowNumberUser: 2,
          RotationName: 0,
          PositionName: 0,
          RotationNumber: 0,
          PositionNumber: 0,
          OriginalPinNamePositionInSEX: lead.x,
          OriginalPinNamePositionInSEY: lead.y,
          PinNumberOrientationInSE: 0,
          PinNameOrientationInSE: 0,
          InternalPin: 0,
          PinNumberLocationside: 3,
          PinNameLocationside: 3,
          PinType: "",
          PortID: portId,
        },
        [
          xml("Objects", {}, [
            sheet.drawn(
              "CIITPinConnectorComp",
              {
                Text: "",
                Internal: 0,
                ptCenterX: at.x,
                ptCenterY: at.y,
                Mobility: 0,
                ...COLORS,
                ...pen(RED),
                ...UNMOVED,
                Hidden: 0,
              },
              [
                electrical(),
                xml(
                  "ConnectList",
                  {},
                  (linksOf.get(id) ?? []).map((end) =>
                    xml("Item", { ID: end, Class: "CODPinComp" }),
                  ),
                ),
              ],
              id,
            ),
            ...labels,
            sheet.drawn("CODLineComp", {
              ArrowAtSource: 0,
              ArrowAtTarget: 0,
              pt0X: lead.x,
              pt0Y: lead.y,
              pt1X: at.x,
              pt1Y: at.y,
              ...COLORS,
              ...pen(color),
              Hidden: 0,
            }),
          ]),
          electrical(modifier),
        ],
      );
    }),
  ];

  const isGround = part.role === "ground";

  const attributes = {
    PenColor: color,
    FgColor: color,
    ...placedAt(origin),
    Hidden: 0,
    ...UNSET_PART,
    DBComponentSectionName: "",
    DBComponentType: 0,
    OrientationFlip: 0,
    OriginalColor: isGround ? 0 : 4294967295,
    FileDataPackageID: "",
    InstanceRefDes: part.role === "part" ? text(name) : "",
    IRSection: "",
    IRSectionID: isGround ? -1 : 0,
    ElvisFlags: 0,
    NumSections: 1,
    CiComponent: componentId,
  };

  sheet.objects.push(
    sheet.drawn(
      isConnector ? "CVirtualConnector" : "CIITSymbolComp",
      isConnector
        ? {
            ...attributes,
            Type: text("NI_EWB_VIRTUAL_LOCAL"),
            ToolTip: text("On-Page Connector"),
            Global: 0,
            BusType: 0,
          }
        : attributes,
      [xml("Objects", {}, children), ...VARIANTS],
      symbolId,
    ),
  );
}

function netlistElement(name: string, id: number, content: string) {
  return xml("Item", { CiID: id, Class: name }, content);
}

/** Multisim's letters for the units of a source's parameters. */
const UNIT_LETTERS = new Map([
  ["V", "V"],
  ["Hz", "F"],
  ["sec", "T"],
]);

/** Tells Multisim which parameters to show: `*` marks the first, `#` any after it. */
function shownParams(params: readonly Param[]) {
  const first = params.findIndex(({ isShown }) => isShown);

  if (first < 0) {
    return "";
  }

  return params
    .map(({ unit, isShown }, index) => {
      const mark = isShown ? (index === first ? "*" : "#") : "";

      return `${mark}${UNIT_LETTERS.get(unit) ?? "X"} N 0 0 100;`;
    })
    .join(" ");
}

/** Writes the netlist's side of a part: its SPICE text, values and ports. */
function writeComponent(
  sheet: SheetWriter,
  { part, name, symbolId, componentId, pins }: Placed,
  circuitId: number,
  nodeIds: ReadonlyMap<number, number>,
) {
  const { group, family, dialog, template, params, role } = part;
  const isPart = role === "part";
  const identity = [group, family, group, family, "1"];

  const filled = new Map([
    [
      4,
      strings([
        ...identity,
        "",
        "",
        "",
        "Lunar Spice",
        "",
        shownParams(params),
      ]),
    ],
    [
      5,
      strings([
        String(dialog),
        isPart || role === "ground" ? "Product" : "",
        group,
        "",
        role === "connector" ? "OnPage" : role === "ground" ? "0" : "",
        template,
      ]),
    ],
    [
      8,
      object(
        "CiaFault",
        {
          FaultType: 3,
          LeakResistanceValue: 100,
          LeakResistanceScale: text("Ohm"),
        },
        xml("FaultPorts"),
      ),
    ],
    [17, double(part.code)],
    [18, strings([])],
    [46, double(0)],
  ]);

  if (isPart) {
    filled.set(
      1,
      object("CiaSpiceTmpltExprt", { String: text(`${template}\n`) }),
    );
    filled.set(2, paramList(params));
    filled.set(
      13,
      object("CiaProperDlg", { ActivePage: 2, LastTimeInTableViewStatus: 0 }, [
        xml(
          "doubles",
          {},
          params.map(() => xml("Item", { Value: 1 })),
        ),
        xml(
          "strings",
          {},
          params.map(({ unit }) => xml("Item", { Value: text(unit) })),
        ),
        xml("parameters"),
        xml("paramindicators"),
      ]),
    );
    filled.set(14, strings(["A"]));
    filled.set(20, double(-1));
    filled.set(21, string(""));
    filled.set(41, string(part.value));
    filled.set(42, string(part.value));
    filled.set(43, string(""));
    filled.set(44, string("0"));
    filled.set(47, strings(["A"]));
    filled.set(52, string(""));
  } else if (role === "ground") {
    filled.set(14, strings(["a"]));
    filled.set(20, double(0));
  }

  sheet.elements.push(
    netlistElement(
      "CiComponent",
      componentId,
      object(
        "CiComponent",
        {
          LocalName: text(role === "ground" ? "0" : name),
          SymCompID: symbolId,
          InstanceID: sheet.guid(),
          Circuit: circuitId,
        },
        [
          slots(isPart ? 53 : 47, Object.fromEntries(filled)),
          xml(
            "Ports",
            {},
            pins.map(({ portId }) => xml("Item", { CiID: portId })),
          ),
        ],
      ),
    ),
    ...pins.map((pin, index) => {
      const number = String(index + 1);
      const pinName = part.pins[index]?.name ?? number;
      const node = nodeIds.get(pin.node);

      return netlistElement(
        "CiPort",
        pin.portId,
        object("CiPort", { LocalName: text(pinName), Component: componentId }, [
          slots(41, {
            4: strings([group, family, "NON", "", number, ""]),
            5: strings([
              ...Array.from({ length: 6 }, () => ""),
              pinName,
              "",
              "GRP:A",
              "",
              "",
              "",
            ]),
            7: object("CiaNodeType", { DWORD: 256 }),
            34: double(14),
            38: double(1),
            40: double(0),
          }),
          xml(
            "Nodes",
            {},
            node === undefined ? "" : xml("Item", { CiID: node }),
          ),
        ]),
      );
    }),
  );
}

/** Writes one net and the ports on it. */
function writeNode(
  sheet: SheetWriter,
  id: number,
  name: string,
  circuitId: number,
  ports: readonly number[],
) {
  const unset = Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => [25 + index, double(-1)]),
  );

  sheet.elements.push(
    netlistElement(
      "CiNode",
      id,
      object("CiNode", { LocalName: text(name), Circuit: circuitId }, [
        slots(34, {
          7: object("CiaNodeType", { DWORD: 256 }),
          11: object("CiaDisplay", {
            ShowLabels: 1,
            ShowValues: 1,
            ShowReferenceID: 0,
            ShowCompIC: 1,
            ShowCompTol: 1,
          }),
          16: double(name === "0" ? 1 : 0),
          21: string(""),
          24: double(0),
          ...unset,
          33: string(""),
        }),
        xml(
          "Ports",
          {},
          ports.map((port) => xml("Item", { CiID: port })),
        ),
      ]),
    ),
  );
}

/** Returns the middle of the longest straight stretch of a net's wires, for its name. */
function nameplace(wires: readonly (readonly Point[])[]) {
  const stretches = wires.flatMap((points) =>
    points.slice(1).map((to, index) => {
      const from = points[index] ?? to;

      return {
        length: Math.abs(to.x - from.x) + Math.abs(to.y - from.y),
        at: {
          x: Math.round((from.x + to.x) / 2) + 2,
          y: Math.round((from.y + to.y) / 2),
        },
      };
    }),
  );

  const [longest] = stretches.toSorted((a, b) => b.length - a.length);

  return longest?.at ?? { x: 0, y: 0 };
}

/** A circuit as a Multisim document, and what it could not carry over. */
export type MultisimExport = {
  text: string;
  /** Names of the parts Multisim gets no counterpart for, such as `Diode D1`. */
  leftOut: string[];
};

/**
 * Writes a circuit file as a Multisim 14 `.ms14` document. Every part takes its symbol
 * and SPICE text along, so the file needs nothing from Multisim's database. Parts without
 * a counterpart are left out and listed.
 */
export function exportMultisim(source: string, title: string): MultisimExport {
  // A copy of its own, since building the netlist changes the elements.
  const { elements } = Circuit.parse(source);

  const kept = elements.filter(
    (element) => element instanceof Wire || multisimPart(element) !== null,
  );

  const leftOut = elements
    .filter((element) => !kept.includes(element))
    .map((element) => element.title());

  let netlist = buildNetlist(kept, "transient");

  // The engine grounds a net by itself when nothing else does; Multisim needs a symbol.
  if (!kept.some((element) => element.referencesGround())) {
    const reference = kept
      .flatMap((element) => element.posts())
      .find((post) => netlist.nodeOfPoint.get(pointKey(post)) === 0);

    if (reference) {
      const { x, y } = reference;

      kept.push(new Ground(x, y, x, y + 16));
      netlist = buildNetlist(kept, "transient");
    }
  }

  const sheet = new SheetWriter();
  const circuitId = sheet.id();
  const partNames = new NameList();
  const placed: Placed[] = [];

  // Labels name their nets first; `0` and `gnd` are ground in SPICE, whatever they label.
  const netNames = new NameList(["0", "gnd"]);
  const nameOfNode = new Map<number, string>([[0, "0"]]);

  for (const [node, info] of netlist.nodes.entries()) {
    if (info.isLabeled) {
      nameOfNode.set(node, netNames.claim(info.name));
    }
  }

  for (const element of kept) {
    const part = multisimPart(element);

    if (!part) {
      continue;
    }

    placed.push({
      part,
      name:
        part.role === "part"
          ? partNames.claim(element.designator)
          : (nameOfNode.get(element.node(0)) ?? "0"),
      symbolId: sheet.id(),
      componentId: sheet.id(),
      pins: part.pins.map(({ at }) => ({
        id: sheet.id(),
        portId: sheet.id(),
        at,
        node: netlist.nodeOfPoint.get(pointKey(at)) ?? 0,
      })),
    });
  }

  // Place the drawing at the top left of a sheet that fits it.
  const covered = [
    ...kept.flatMap((element) => [element.start, element.end]),
    ...placed.flatMap(({ part }) => [
      ...part.pins.map(({ at }) => at),
      ...part.strokes.flatMap(strokePoints),
    ]),
  ];

  const scaled = (value: number) => Math.round(value * SCALE);
  const toGrid = (value: number) => Math.floor(value / 9) * 9;
  const left = toGrid(Math.min(...covered.map(({ x }) => scaled(x)))) - MARGIN;
  const top = toGrid(Math.min(...covered.map(({ y }) => scaled(y)))) - MARGIN;

  const toSheet = ({ x, y }: Point): Point => ({
    x: scaled(x) - left,
    y: scaled(y) - top,
  });

  const pins: WiredPin[] = placed.flatMap((entry) => entry.pins);

  const wiring = routeWires(
    kept.filter((element) => element instanceof Wire),
    pins,
  );

  // Only nets with a part on them exist for Multisim; a stray wire carries nothing.
  const portsOfNode = new Map<number, number[]>();

  for (const { node, portId } of placed.flatMap((entry) => entry.pins)) {
    portsOfNode.set(node, [...(portsOfNode.get(node) ?? []), portId]);
  }

  const links = wiring.wires.flatMap((wire) => {
    const [first] = wire.points;
    const node = first && netlist.nodeOfPoint.get(pointKey(first));

    return node !== undefined && portsOfNode.has(node)
      ? [{ ...wire, node }]
      : [];
  });

  const wiredNodes = [...new Set(links.map(({ node }) => node))];
  const nodeIds = new Map(wiredNodes.map((node) => [node, sheet.id()]));
  const nodeTextIds = new Map(wiredNodes.map((node) => [node, sheet.id()]));
  const junctionIds = new Map<string, number>();

  /** The ends of wires on each pin and junction, by its id. */
  const linksOf = new Map<number, number[]>();

  const connect = (end: WireEnd, at: Point) => {
    const isPin = end.kind === "pin";
    const target = isPin ? end.id : (junctionIds.get(end.key) ?? sheet.id());

    if (!isPin) {
      junctionIds.set(end.key, target);
    }

    const id = sheet.id();

    linksOf.set(target, [...(linksOf.get(target) ?? []), id]);
    sheet.references.push(
      sheet.drawn(
        "CODPinComp",
        {
          Text: "",
          Internal: 0,
          CenterX: at.x,
          CenterY: at.y,
          Mobility: 1,
          "Pen-Style": 5,
          "Pen-Width": 1,
          "Pen-Color": 0,
          Hidden: 0,
        },
        [
          electrical(),
          xml(
            "ConnectList",
            {},
            xml("Item", {
              ID: target,
              Class: isPin ? "CIITPinConnectorComp" : "CODPinComp",
            }),
          ),
        ],
        id,
      ),
    );

    return id;
  };

  const linksOfNode = new Map<number, { id: number; points: Point[] }[]>();

  for (const { points, from, to, node } of links) {
    const id = sheet.id();
    const placedPoints = points.map(toSheet);
    const start = placedPoints[0] ?? { x: 0, y: 0 };
    const end = placedPoints.at(-1) ?? start;

    linksOfNode.set(node, [
      ...(linksOfNode.get(node) ?? []),
      { id, points: placedPoints },
    ]);

    sheet.objects.push(
      sheet.drawn(
        "CIITLinkComp",
        {
          ArrowAtSource: 0,
          ArrowAtTarget: 0,
          LineHidden: 0,
          ...COLORS,
          PenColor: RED,
          ...pen(RED),
          Hidden: 0,
          ShowWhenNetSet: 0,
          Connect1: connect(from, start),
          Connect2: connect(to, end),
          IsElvisHiddenWireFlags: 0,
          Node: nodeIds.get(node) ?? 0,
          NodeText: nodeTextIds.get(node) ?? 0,
        },
        [
          xml(
            "Points",
            {},
            placedPoints.map(({ x, y }) => xml("Item", { X: x, Y: y })),
          ),
          electrical({
            name: "NI_EWB_NET_AUTONAMED",
            value: "",
            guid: sheet.guid(),
          }),
        ],
        id,
      ),
    );
  }

  for (const [key, id] of junctionIds) {
    const { x, y } = toSheet(wiring.junctions.get(key) ?? { x: 0, y: 0 });

    sheet.objects.push(
      sheet.drawn(
        "CODPinComp",
        {
          Text: "",
          Internal: 0,
          CenterX: x,
          CenterY: y,
          Mobility: 0,
          PenColor: RED,
          ...pen(RED),
          ...UNMOVED,
          Hidden: 0,
        },
        [
          electrical(),
          xml(
            "ConnectList",
            {},
            (linksOf.get(id) ?? []).map((end) =>
              xml("Item", { ID: end, Class: "CODPinComp" }),
            ),
          ),
        ],
        id,
      ),
    );
  }

  for (const entry of placed) {
    writeSymbol(sheet, entry, toSheet, linksOf);
    writeComponent(sheet, entry, circuitId, nodeIds);
  }

  // Unlabeled nets are numbered from 1, as Multisim numbers them.
  let nextNet = 1;

  for (const node of wiredNodes) {
    const name = nameOfNode.get(node) ?? netNames.claim(String(nextNet));

    if (!nameOfNode.has(node)) {
      nextNet += 1;
      nameOfNode.set(node, name);
    }

    const drawnLinks = linksOfNode.get(node) ?? [];

    writeNode(
      sheet,
      nodeIds.get(node) ?? 0,
      name,
      circuitId,
      portsOfNode.get(node) ?? [],
    );
    sheet.references.push(
      sheet.drawn(
        "CODNodeTextComp",
        {
          Output: "",
          ...COLORS,
          PenColor: RED,
          ...font(6, "Font", "Lucida Console"),
          ...placedAt(nameplace(drawnLinks.map(({ points }) => points))),
          Hidden: 0,
          HorizontalAlign: 0,
          VerticalAlign: 0,
          KeepCurrentFont: 0,
        },
        [
          xml(
            "Links",
            {},
            drawnLinks.map(({ id }) =>
              xml("Item", { ID: id, Class: "CIITLinkComp" }),
            ),
          ),
        ],
        nodeTextIds.get(node) ?? 0,
      ),
    );
  }

  const circuit = netlistElement(
    "CiCircuit",
    circuitId,
    object("CiCircuit", { LocalName: "" }, [
      xml("Attributes"),
      xml("Models"),
      xml(
        "Nodes",
        {},
        [...nodeIds.values()].map((id) => xml("Item", { CiID: id })),
      ),
      xml("Probes"),
      xml("ProbeExts"),
      xml("CompAddRefs"),
      xml(
        "Components",
        {},
        placed.map(({ componentId }) => xml("Item", { CiID: componentId })),
      ),
    ]),
  );

  const extent = (points: readonly number[], origin: number) =>
    Math.max(...points) - origin + MARGIN;

  return {
    text: multisimDocument({
      title,
      width: Math.max(
        SMALLEST_SHEET.width,
        extent(
          covered.map(({ x }) => scaled(x)),
          left,
        ),
      ),
      height: Math.max(
        SMALLEST_SHEET.height,
        extent(
          covered.map(({ y }) => scaled(y)),
          top,
        ),
      ),
      circuitId,
      objects: sheet.objects,
      references: sheet.references,
      elements: [circuit, ...sheet.elements],
    }),
    leftOut,
  };
}
