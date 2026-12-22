import { object, text, xml } from "./xml";

/** Pixels in an inch of Multisim's sheet. */
export const PIXELS_PER_INCH = 96;

/** What the document wraps: drawn objects, wire ends, and the circuit's netlist. */
export type SheetContent = {
  title: string;
  /** Size of the sheet, in pixels. */
  width: number;
  height: number;
  /** The circuit element's id, which the drawing refers to. */
  circuitId: number;
  objects: readonly string[];
  references: readonly string[];
  elements: readonly string[];
};

/** Side of the drawing area Multisim gives its project pages, in its own units. */
const PAGE_SIZE = 30_000_000;

const PAGE_ID = 281;

const PAGE_FRAME_ID = 282;

const SHEET_ID = 283;

const SHEET_FRAME_ID = 284;

const CONTAINER_ID = 285;

const COMPONENT_ID = 287;

const PROJECT_GUID = "{4C554E41-5350-4943-4500-000000000001}";

const SHEET_GUID = "{4C554E41-5350-4943-4500-000000000002}";

const SAVE_GUID = "{4C554E41-5350-4943-4500-000000000003}";

const PAGE_GUID = "{4C554E41-5350-4943-4500-000000000004}";

const COMPONENT_GUID = "{4C554E41-5350-4943-4500-000000000005}";

const DATA_MAP = object("CDataElementMap", {}, xml("MapData"));

const ELEMENT_MAP = xml("DataElementMap", {}, DATA_MAP);

const DRAWN = {
  Layer: 511,
  LineColor: 2,
  LineRGB: 0,
  FillColor: 2,
  FillRGB: 0,
};

const LINE = { LineThickness: 0, CurveMode: 1, EndCap: 0 };

const SHEET_DRAWN = {
  ...DRAWN,
  ObjectInfo: 16842788,
  ...LINE,
  Rotation: 0,
  MultiObjects: 0,
  Mirrored: 0,
  Name: "",
};

/** The attributes every composite of drawn objects carries. */
const COMPOSITE = {
  instID: 0,
  Stretchable: 1,
  Moveable: 1,
  LabelSelectable: 1,
  Selectable: 1,
  LockedPenColor: 0,
  LockedBrushColor: 0,
  Layer: 511,
  Hidden: 0,
};

const FAVORITE_LAYERS = xml(
  "FavoriteLayers",
  {},
  Array.from({ length: 10 }, () => xml("FavoriteLayer", { Layer: 0 })),
);

const COLORS = object(
  "ColorDefinition",
  { Class: "CColorDefinition", Name: "", Default: 0 },
  xml("ColorInfo", {
    Class: "CColorInfo",
    ID: 1,
    Type: 1,
    Name: text("Background"),
    RGB: 16777215,
  }),
);

/** The corners of a page, as a sheet or its frame lists them. */
function corners(points: readonly (readonly [number, number])[]) {
  return xml(
    "Object",
    {},
    points.map(([x, y]) => xml("Point", { Class: "CDrawPoint", X: x, Y: y })),
  );
}

const PAGE_CORNERS = corners([
  [0, 0],
  [PAGE_SIZE, 0],
  [PAGE_SIZE, PAGE_SIZE],
  [0, PAGE_SIZE],
]);

const FRAME_CORNERS = corners([
  [0, 0],
  [0, PAGE_SIZE],
  [PAGE_SIZE, PAGE_SIZE],
  [PAGE_SIZE, 0],
]);

function store(content = "") {
  return xml(
    "Store",
    { Class: "CDrawingStore" },
    xml("DataTreeContainer", { Class: "CTreeDataContainer" }, content),
  );
}

/** The frame around a page, which each of Multisim's nested sheets repeats. */
function frame(id: number) {
  return xml("Group", {}, [
    store(
      xml(
        "Rectangle",
        {
          Class: "CDrawRectangle",
          ObjectID: id,
          ...DRAWN,
          ObjectInfo: 38,
          ...LINE,
        },
        [ELEMENT_MAP, FRAME_CORNERS],
      ),
    ),
    xml("RefPoint", { Class: "CRefPoint", X: 0, Y: 0 }),
  ]);
}

function grid(style: number, secondStep: number) {
  return xml(
    "Variable",
    {},
    xml("OrthogonalGrid", {
      Class: "COrthogonalGrid",
      GridStyle: style,
      VisibleStep: 1_000_000,
      GridStep: 1,
      SecondGridStep: secondStep,
    }),
  );
}

function unit(name: string, factor: string) {
  return xml("UnitInfo", {
    Class: "CUnitInfo",
    Name: text(name),
    Factor: factor,
    DBFactor: 1,
    Indicator: text(name),
  });
}

const EXPORT_CONTAINER = { Class: "CExportContainer", SortNum: 0 };

const EXPORT_INFORMATION = xml(
  "ExportInformation",
  {
    Class: "CTotalExportInformation",
    Init: 1,
    CurSel: "",
    OutFolder: text(".\\Ultiboard Exports\\"),
    OutOptions: 3,
  },
  [
    xml("DataExportContainer", { ...EXPORT_CONTAINER, Name: text("Default") }),
    xml(
      "CurrentContainer",
      { Type: 4 },
      xml("DataExportContainer", { ...EXPORT_CONTAINER, Name: "" }),
    ),
  ],
);

function composite(name: string, content: SheetContent | null) {
  return object(name, COMPOSITE, [
    xml("Objects", {}, content?.objects),
    xml("ReferencedComponents", {}, content?.references),
  ]);
}

/** The smallest sheet, Multisim's size A. */
export const SMALLEST_SHEET = {
  width: 10 * PIXELS_PER_INCH,
  height: 7.5 * PIXELS_PER_INCH,
};

/** The sheet's size and what it shows. Without a size, Multisim cannot draw it. */
function sheetSettings({ width, height }: SheetContent) {
  const isSmallest =
    width === SMALLEST_SHEET.width && height === SMALLEST_SHEET.height;

  const settings = {
    "Border ON": 1,
    "Color Scheme": "White Background",
    "Grid ON": 0,
    "Rename Components": 0, // Keep Lunar Spice's names.
    "Rename Nodes": 0,
    "Sheet Height": height,
    "Sheet Height In Inch": height / PIXELS_PER_INCH,
    "Sheet Height Pixels In Inch": PIXELS_PER_INCH,
    "Sheet Measurement Units": "Inches",
    "Sheet Orientation": "Landscape",
    "Sheet Size": isSmallest ? "A" : "Custom",
    "Sheet Width": width,
    "Sheet Width In Inch": width / PIXELS_PER_INCH,
    "Sheet Width Pixels In Inch": PIXELS_PER_INCH,
    "Show Component Label": 1,
    "Show Component RefID": 1,
    "Show Component Value": 1,
    "Show Node Names": 2, // As each net says.
    "Show On-page Connector Name": 1,
    "Show Pin Name": 2, // As each part says.
    "Show Pin Number": 2,
    "Wire Width": 1,
    "Zoom Level": 1,
  };

  return xml(
    "Settings",
    {},
    Object.entries(settings).map(([key, value]) =>
      xml(
        "Element",
        { Key: text(key) },
        xml("Item", { Value: text(String(value)) }),
      ),
    ),
  );
}

/** The schematic: its page settings, drawn objects and netlist. */
function diagram(content: SheetContent) {
  const attributes = {
    Orientation: 2,
    ArrowSize: 0,
    LeftMargin: 0.7,
    RightMargin: 0.2,
    TopMargin: 0.2,
    BottomMargin: 0.2,
    PageWidth: content.width / PIXELS_PER_INCH,
    PageHeight: content.height / PIXELS_PER_INCH,
    PrintZoom: 100,
    SetupInInches: 1,
    PrintFitOnePage: 0,
    PrintIn2Color: 1,
    PrintBackground: 0,
    PrintInstrument: 0,
    PrintSubckt: 0,
    SimState: "",
    SimStateDataInOldVersion: 0,
    OwnerName: "",
    DiagDescription: "",
    SimulationLevel: 0,
    MultisimInternalVersion: 1000,
    PhaseShiftReversed: 1,
    DescriptionBox: text("HIDE:45:135:750:432:"),
    Tolerances: "",
  };

  return object("CIITDiagram", attributes, [
    xml("Components", {}, composite("CODComposite", content)),
    xml("Background", {}, composite("CIITBorderComposite", null)),
    object("CiCircuitXMLizeHelper", { Circuit: content.circuitId }),
    xml(
      "CircPrefs",
      {},
      object("CIITCircuitPrefs", {}, sheetSettings(content)),
    ),
    xml(
      "Restrictions",
      {},
      object("CCircuitRestriction", {}, [
        object("CCircuitGeneral", {
          Password: "",
          ShowCompValue: 1,
          ShowCorpDB: 1,
          ShowCompFault: 1,
          UseSubcircuits: 1,
          ShowBinInstrument: 1,
          ShowBinMultisimDB: 1,
          ShowBinUserDB: 1,
          ShowBinInUse: 1,
          CircuitLocked: 1,
        }),
        xml("AnalysisEnable"),
      ]),
    ),
    xml("PCBLayers"),
    xml("HiddenTitleBlockStorage", {}, composite("CODComposite", null)),
    xml("Elements", {}, content.elements),
  ]);
}

/** The sheet that holds the schematic. */
function schematicSheet(content: SheetContent) {
  return xml(
    "SheetContainer",
    { Class: "CSheetContainer", ObjectID: CONTAINER_ID },
    [
      ELEMENT_MAP,
      xml(
        "Sheet",
        {},
        xml(
          "Variable",
          {},
          xml(
            "DesignSheet",
            {
              Class: "CSCH_CAPSubSheet",
              ObjectID: SHEET_ID,
              ...SHEET_DRAWN,
              DocType: text("SCH_CAPDESIGN"),
              Title: text(content.title),
              PageName: text("1"),
              WorkAreaLeft: -148_500_000,
              WorkAreaBottom: -105_000_000,
              WorkAreaRight: 148_500_000,
              WorkAreaTop: 105_000_000,
              SheetID: SHEET_GUID,
              SaveID: SAVE_GUID,
            },
            [
              ELEMENT_MAP,
              PAGE_CORNERS,
              frame(SHEET_FRAME_ID),
              xml("Sheet", {}, [
                grid(0, 500_000),
                FAVORITE_LAYERS,
                object("LayerDefinition", { Class: "CLayerDefinition" }),
                COLORS,
                unit("nm", "1."),
                xml("PreSubSheet"),
                store(),
                xml(
                  "XMLSubSheet",
                  {},
                  object("CIITHierDoc", {}, [
                    xml("Diagram", {}, diagram(content)),
                    xml("InstrumentsData"),
                  ]),
                ),
                EXPORT_INFORMATION,
                xml("TTFont"),
              ]),
            ],
          ),
        ),
      ),
    ],
  );
}

/** The project page, which shows the schematic as its one sheet. */
function projectPage(title: string) {
  const variants = xml(
    "Variant",
    { Class: "CSheetVariantData", CurrentVariant: text("Default1") },
    [
      xml(
        "SheetVariantMap",
        {},
        xml(
          "VariantNames",
          { VariantName: text("Default1") },
          xml("VariantData", { Class: "CVariantData", Comments: "" }),
        ),
      ),
      xml(
        "Reports",
        { Class: "CReportVariantData", IncludeVariantByDefault: 1 },
        xml("SheetVariantMap"),
      ),
    ],
  );

  const component = xml(
    "Group",
    {
      Class: "CSheetComponent",
      ObjectID: COMPONENT_ID,
      ...SHEET_DRAWN,
      ObjectInfo: 16842790,
      SheetName: text(title),
      GUID: COMPONENT_GUID,
      Path: "",
      PathAbs: "",
    },
    [
      ELEMENT_MAP,
      PAGE_CORNERS,
      frame(SHEET_FRAME_ID),
      xml(
        "Extensions",
        {},
        xml(
          "Extension",
          { Class: "CMultisimSheetComponentExtension" },
          variants,
        ),
      ),
    ],
  );

  return xml(
    "DesignSheet",
    {
      Class: "CDrwSubSheet",
      ObjectID: PAGE_ID,
      ...SHEET_DRAWN,
      DocType: text("PROJECT"),
      Title: text(title),
      PageName: text("1"),
      WorkAreaLeft: -3_000_000,
      WorkAreaBottom: -3_000_000,
      WorkAreaRight: 33_000_000,
      WorkAreaTop: 33_000_000,
      SheetID: PAGE_GUID,
    },
    [
      ELEMENT_MAP,
      PAGE_CORNERS,
      frame(PAGE_FRAME_ID),
      xml("Sheet", {}, [
        grid(2, 1),
        FAVORITE_LAYERS,
        xml("LayerDefinition", { Class: "CLayerDefinition" }),
        COLORS,
        unit("mil", "3.937007874015748e-005"),
        xml("PreSubSheet"),
        store(component),
        xml("SubSheet"),
        EXPORT_INFORMATION,
        xml("TTFont"),
      ]),
    ],
  );
}

/** Project data Multisim expects beside its sheets. */
function extensions(title: string) {
  const handler = object("CNetPropertyHandler", {}, DATA_MAP);

  const designators = xml(
    "RefDesMgrs",
    {},
    xml("RefDesMgr", { Class: "CIITHierRefDesManager" }, [
      xml("ComponentPins"),
      xml(
        "RefDesInfoContainers",
        {},
        xml(
          "RefDesInfoContainer",
          {
            Class: "CIITHierRefDesInfoContainer",
            CIR: text(`#1/${title}:`),
            UsePreOffset: 0,
            Prefix: "",
            Offset: 0,
            UsePreOffsetParent: 0,
            PrefixParent: "",
            OffsetParent: 0,
          },
          xml("CIRToInfoMap"),
        ),
      ),
      xml("RefDesPrefixUsageMap"),
    ]),
  );

  return xml("Extensions", {}, [
    xml(
      "Extension",
      { Class: "CODProjectExtension" },
      object("CDesignNetContainer", { BusLineMode: 1 }, [
        xml("NetLabels"),
        handler,
        handler,
      ]),
    ),
    xml(
      "Extension",
      {
        Class: "CMultisimExtension",
        ErcRule: text(
          "000000000022222020020221020022021020022200020021100020000000000022222002222222222",
        ),
        BuslineMode: 1,
        PcbUnits: text("mil"),
        ActiveAnalysis: text("user"),
      },
      [
        designators,
        object("CCompInstancePropManager", {}, xml("RefDesGUIDsForSave")),
        object("CCopperLayersSettingExtension", {
          LayerPairs: 1,
          TopBuildUps: 0,
          BottomBuildUps: 0,
        }),
      ],
    ),
  ]);
}

/** Returns a whole Multisim 14 document around `content`, as uncompressed XML. */
export function multisimDocument(content: SheetContent) {
  const title = text(content.title);

  const project = xml(
    "Project",
    {
      Class: "CProject",
      ProgramVersion: "14.0.0.0",
      CurrentVersion: "",
      Name: title,
      ProjectID: PROJECT_GUID,
      AppName: text("Multisim"),
      AppExeVer: text("14.0.587.0"),
      AppVersion: text("14.0.587"),
      AppBuildDate: "",
      User: "",
      Dusted: 0,
      IsElvisProject: 0,
      ElvisProjectVersion: 0,
      LockedByUser: "",
    },
    [
      xml("UniqueSheets", {}, xml("SheetInfos", {}, schematicSheet(content))),
      projectPage(content.title),
      xml(
        "UniqueSheetGroups",
        {},
        xml("SheetGroupInfo", { FirstSheetComponentObjectID: COMPONENT_ID }),
      ),
      xml(
        "ViewState",
        {
          Class: "CViewState",
          WindowPlacement: text("44,2,3,-1,-1,-8,-30,110,110,923,521"),
          TabIndex: 1,
        },
        [
          xml(
            "Path",
            {},
            xml("PathElement", { PageName: text("1"), ID: COMPONENT_ID }),
          ),
          xml("IITViewState", { OffsetX: 0, OffsetY: 0, ZoomIndex: 14 }),
        ],
      ),
      extensions(content.title),
      xml("TreeInstDataMap"),
      xml("TTFont"),
    ],
  );

  return `<?xml version="1.0" encoding="ASCII"?>\n${xml(
    "MSMElectronicsWorkbench",
    { Schema: 67 },
    project,
  )}\n`;
}
