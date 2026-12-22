type Attributes = Readonly<Record<string, string | number>>;

/** Escapes a value for an XML attribute. */
function escapeAttribute(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Returns one XML element holding `children`, which are already XML. */
export function xml(
  name: string,
  attributes: Attributes = {},
  children: string | readonly string[] = "",
): string {
  const head = Object.entries(attributes)
    .map(([key, value]) => ` ${key}="${escapeAttribute(String(value))}"`)
    .join("");

  const body = [children].flat().join("\n");

  return body ? `<${name}${head}>\n${body}\n</${name}>` : `<${name}${head}/>`;
}

/** Returns an element that names its own class, as Multisim writes every object. */
export function object(
  name: string,
  attributes: Attributes = {},
  children: string | readonly string[] = "",
) {
  return xml(name, { Class: name, ...attributes }, children);
}

/**
 * Codes text the way Multisim stores it: `&ASC` before plain ASCII, or `&UNI` before text
 * whose other characters are written as `_uc1` and four hex digits. Empty text has no prefix.
 */
export function text(value: string) {
  if (value === "") {
    return "";
  }

  let isAscii = true;
  let coded = "";

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code < 128) {
      coded += value[index];
    } else {
      isAscii = false;
      coded += `_uc1${code.toString(16).padStart(4, "0")}`;
    }
  }

  return `${isAscii ? "&ASC" : "&UNI"}${coded}`;
}
