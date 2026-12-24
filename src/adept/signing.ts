// Ported from calibre-plugin/libadobe.py in the ACSM Input Plugin
// Copyright (c) 2021-2026 Leseratte10

import { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"
import { constants, createHash, privateEncrypt } from "node:crypto"

import { XML } from "bun"
import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

import { ADEPT_NAMESPACE } from "#namespaces.ts"
import type { XmlAttribute, XmlElement } from "#xml.ts"
import { parseXml } from "#xml.ts"

const TAG = { element: 1, children: 2, end: 3, text: 4, attribute: 5 } as const

const UNHASHED_ELEMENTS = new Set(["hmac", "signature"])

/** The server splits longer text into pieces of this many bytes. */
const TEXT_LIMIT = 0x7f_ff

/**
 * The whitespace at both ends that Java's `String.strip()` removes. JavaScript's own `\s` also has the no-break spaces,
 * and lacks four control characters.
 */
const JAVA_WHITESPACE =
  // oxlint-disable-next-line unicorn/no-hex-escape no-control-regex - Java trims these control characters, and regexp/hexadecimal-escape requires the hex form
  /^[[\s\x1C-\x1F]--[\xA0\u{2007}\u{202F}\u{FEFF}]]+|[[\s\x1C-\x1F]--[\xA0\u{2007}\u{202F}\u{FEFF}]]+$/gv

const encodeTag = (tag: keyof typeof TAG) => Buffer.from([TAG[tag]])

/** Encodes bytes after their length, of which the server only keeps the lowest 16 bits. */
const encodeBytes = (bytes: Buffer) => {
  const length = Buffer.alloc(2)
  length.writeUInt16BE(bytes.length % 0x1_00_00)
  return Buffer.concat([length, bytes])
}

const encodeString = (value: string) => encodeBytes(Buffer.from(value))

const compareBytes = (left: string, right: string) => Buffer.compare(Buffer.from(left), Buffer.from(right))

const compareAttributes = (left: XmlAttribute, right: XmlAttribute) =>
  compareBytes(left.namespace, right.namespace) || compareBytes(left.name, right.name)

const encodeAttribute = ({ name, namespace, value }: XmlAttribute): Buffer[] => [
  encodeTag("attribute"),
  encodeString(namespace),
  encodeString(name),
  encodeString(value),
]

const encodeText = (text: string): Buffer[] => {
  const bytes = Buffer.from(text.replaceAll(JAVA_WHITESPACE, ""))
  const pieces: Buffer[] = []
  for (let offset = 0; offset < bytes.length; offset += TEXT_LIMIT)
    pieces.push(encodeTag("text"), encodeBytes(bytes.subarray(offset, offset + TEXT_LIMIT)))
  return pieces
}

const encodeElement = (element: XmlElement): Buffer[] => {
  const { name, namespace, attributes, children } = element
  if (namespace === ADEPT_NAMESPACE && UNHASHED_ELEMENTS.has(name)) return []

  return [
    encodeTag("element"),
    encodeString(namespace),
    encodeString(name),
    ...attributes.toSorted(compareAttributes).flatMap(encodeAttribute),
    encodeTag("children"),
    ...children.flatMap((child) => (typeof child === "string" ? encodeText(child) : encodeElement(child))),
    encodeTag("end"),
  ]
}

/** Hashes an element the way the server does. Its `hmac` and `signature` elements don't count. */
export const hashElement = (element: XmlElement): Buffer => {
  const hash = createHash("sha1")
  for (const bytes of encodeElement(element)) hash.update(bytes)
  return hash.digest()
}

const DECLARATION = `<?xml version="1.0"?>`

/** Writes a document with its signature as the last element. */
export const signDocument = (document: XML.NodeInput, signingKey: KeyObject): Result<string> => {
  const unsigned = attempt(() => XML.stringify(document))
  if (isErr(unsigned)) return err("failed to write the request", unsigned)

  // Hash what was written, so the signature covers the document as the server reads it.
  const root = parseXml(unsigned)
  if (isErr(root)) return root

  // The server expects the padded hash alone. A normal RSA-SHA1 signature adds a prefix to it.
  const signature = attempt(() =>
    privateEncrypt({ key: signingKey, padding: constants.RSA_PKCS1_PADDING }, hashElement(root)),
  )
  if (isErr(signature)) return err("failed to sign the request", signature)

  const signatureElement = { name: "adept:signature", children: [signature.toString("base64")] }
  return DECLARATION + XML.stringify({ ...document, children: [...(document.children ?? []), signatureElement] })
}
