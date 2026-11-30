// A small XML writer, for the digital financial statement (iXBRL, which is
// XHTML). Documents are built as a tree of elements and serialized here, so
// every text and attribute value is escaped in one place and the output is
// well-formed whatever users typed into it. DB-free.

export type XmlAttributes = Record<string, string | number | null | undefined>;

export interface XmlElement {
  name: string;
  attributes: XmlAttributes;
  children: XmlNode[];
}

// Text, an element, or a list of them; null, undefined and false are nothing,
// so children can be written with && and ?:.
export type XmlNode = XmlElement | string | null | undefined | false | XmlNode[];

export function el(name: string, attributes: XmlAttributes = {}, ...children: XmlNode[]): XmlElement {
  return { name, attributes, children };
}

// Characters XML 1.0 can't hold at all (most control characters, unpaired
// surrogates, U+FFFE/U+FFFF) are dropped rather than written.
const INVALID_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// Element and attribute names are ours, never a user's, but a mistake in one
// must not produce something that isn't XML.
const NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/;

function checkName(name: string): string {
  if (!NAME.test(name)) throw new Error(`Not an XML name: ${JSON.stringify(name)}`);
  return name;
}

function escapeText(text: string): string {
  return text
    .replace(INVALID_CHARACTERS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttribute(value: string): string {
  return escapeText(value)
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
    .replace(/\t/g, '&#9;');
}

export function serializeXml(node: XmlNode): string {
  if (node === null || node === undefined || node === false) return '';
  if (typeof node === 'string') return escapeText(node);
  if (Array.isArray(node)) return node.map(serializeXml).join('');
  const attributes = Object.entries(node.attributes)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([name, value]) => ` ${checkName(name)}="${escapeAttribute(String(value))}"`)
    .join('');
  const content = node.children.map(serializeXml).join('');
  const name = checkName(node.name);
  return content === '' ? `<${name}${attributes}/>` : `<${name}${attributes}>${content}</${name}>`;
}

export function xmlDocument(root: XmlElement): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serializeXml(root)}\n`;
}
