// Ported from tests/test_adobe_hashing.py in the ACSM Input Plugin
// Copyright (c) 2021-2026 Leseratte10

import { describe, expect, it } from "bun:test"
import { Buffer } from "node:buffer"
import { constants, generateKeyPairSync, publicDecrypt } from "node:crypto"

import { CryptoHasher } from "bun"

import { expectValue } from "#__tests__/results.ts"
import { hashElement, signDocument } from "#adept/signing.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import { parseXml, readText } from "#xml.ts"

const hash = (xml: string) => hashElement(expectValue(parseXml(xml))).toString("hex")

/** Each string is a 2-byte big-endian length and then its UTF-8 bytes. */
const encodeString = (value: string) => {
  const bytes = Buffer.from(value)
  return Buffer.concat([Buffer.from([Math.floor(bytes.length / 256), bytes.length % 256]), bytes])
}

const sha1 = (parts: Buffer[]) => new CryptoHasher("sha1").update(Buffer.concat(parts)).digest("hex")

const hashTitle = (text: string) => hash(`<title xmlns="http://ns.adobe.com/adept">${text}</title>`)

const buildTitleHash = (text: string) =>
  sha1([
    Buffer.from([1]),
    encodeString(ADEPT_NAMESPACE),
    encodeString("title"),
    Buffer.from([2]),
    ...(text === "" ? [] : [Buffer.from([4]), encodeString(text)]),
    Buffer.from([3]),
  ])

const VOUCHER = `
  <fulfillmentToken fulfillmentType="free" auth="user" xmlns="http://ns.adobe.com/adept">
  <distributor>urn:uuid:6f633050-ac85-48e7-9204-831bd44db21b</distributor>
  <operatorURL>https://example.com/fulfillment</operatorURL>
  <transaction>351f9325-da50-492a-ab56-f1adc995ce1c-00000001</transaction>
  <expiration>2021-12-18T21:26:05+00:00</expiration>
  <resourceItemInfo>
    <resource>urn:uuid:6f300313-d746-44b6-8c88-5b2afa8e0909</resource>
    <resourceItem>1</resourceItem>
    <metadata>
      <dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Book title</dc:title>
      <dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">Book author</dc:creator>
      <dc:publisher xmlns:dc="http://purl.org/dc/elements/1.1/">Book publisher</dc:publisher>
      <dc:identifier xmlns:dc="http://purl.org/dc/elements/1.1/">Book identifier</dc:identifier>
      <dc:format xmlns:dc="http://purl.org/dc/elements/1.1/">application/epub+zip</dc:format>
      <dc:language xmlns:dc="http://purl.org/dc/elements/1.1/">en-us</dc:language>
    </metadata>
    <licenseToken>
      <resource>urn:uuid:fca00d01-4eaf-4c70-b00c-1caa9a71f5be</resource>
      <permissions><display/><excerpt/><print/><play/></permissions>
    </licenseToken>
  </resourceItemInfo>
  <hmac>fHv+2R4N61aP6d0S8/g+RRHEGPE=</hmac>
  </fulfillmentToken>`

const NOTIFICATION = `
  <adept:notification xmlns:adept="http://ns.adobe.com/adept">
  <adept:user>urn:uuid:6e5393e0-ff13-4ae8-8f6c-6654182ac7d5</adept:user>
  <adept:device>urn:uuid:51abfbaf-f0e8-474d-b031-626c5224f90f</adept:device>
  <adept:nonce>eVr2pi26AAAAAAAA</adept:nonce>
  <adept:expiration>2022-08-03T09:16:22Z</adept:expiration>
    <body xmlns="http://ns.adobe.com/adept">
      <fulfillment>6ccfbc7a-349b-40ad-82d8-d7a4c717ca13-00000271</fulfillment>
      <transaction>237493726-1749302749327354-Wed Aug 03 09:16:22 UTC 2022</transaction>
      <user>urn:uuid:6e5393e0-ff13-4ae8-8f6c-6654182ac7d5</user>
      <fulfilled>true</fulfilled>
      <returned>true</returned>
      <hmac>CB3Ql1FAJD957t5n749q5ZO8IzU=</hmac>
    </body>
  </adept:notification>`

const LONG_VALUE = "A".repeat(70_000)
const wrapInNotification = (child: string) =>
  `<adept:notification xmlns:adept="http://ns.adobe.com/adept">${child}</adept:notification>`

const NON_ASCII = `<fulfillmentToken fulfillmentType="free" auth="user" xmlns="http://ns.adobe.com/adept">
  <resourceItemInfo><metadata>
    <dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Caf\u00E9 au lait</dc:title>
  </metadata></resourceItemInfo></fulfillmentToken>`

/** The whitespace that Java trims and XML doesn't have, as hex code points. */
const JAVA_WHITESPACE = "1680 2000 2001 2002 2003 2004 2005 2006 2008 2009 200A 2028 2029 205F 3000".split(" ")

/** The no-break spaces and U+0085, which other languages trim. */
const OTHER_WHITESPACE = "00A0 2007 202F 0085".split(" ")

const toCharacter = (codePoint: string) => String.fromCodePoint(Number.parseInt(codePoint, 16))

describe("hashElement", () => {
  it.each([
    ["an .acsm", VOUCHER, "3452e3d11cdd70eb90323f291c06afafe10e098a"],
    ["a request with an inner namespace", NOTIFICATION, "8b0a24ba37c4333d93650c6ce52f8ee779f21533"],
    [
      "very long text",
      wrapInNotification(`<adept:testCodeForACSMInput>${LONG_VALUE}</adept:testCodeForACSMInput>`),
      "9aea16fae05cc4487153d0bdd07eda8c8974f32e",
    ],
    [
      "a very long attribute",
      wrapInNotification(`<adept:testCodeForACSMInput dummy="${LONG_VALUE}"></adept:testCodeForACSMInput>`),
      "a1824db08ec72fc8a03a0bed5fcfdc88e27a157f",
    ],
    ["text that isn't ASCII", NON_ASCII, "1b3cdf43f9f7d296d91476b2c05d0b5dd58f9c00"],
  ])("should hash %s like the server", (_, xml, expected) => {
    expect(hash(xml)).toBe(expected)
  })

  it("should sort attributes by namespace and then name, as UTF-8 bytes", () => {
    const attributes = [`zeta="1"`, `ax:a="2"`, `\u00E9lan="3"`, `a:b="4"`, `Alpha="5"`, `\uF900="6"`, `\u{20000}="7"`]
    const [xml, reversedXml] = [attributes, attributes.toReversed()].map(
      (written) =>
        `<adept:test xmlns:adept="http://ns.adobe.com/adept" xmlns:a="http://example.com/a"
          xmlns:ax="http://example.com/a/x" ${written.join(" ")}/>`,
    )
    const sorted = [
      ["", "Alpha", "5"],
      ["", "zeta", "1"],
      ["", "\u00E9lan", "3"],
      ["", "\uF900", "6"],
      ["", "\u{20000}", "7"],
      ["http://example.com/a", "b", "4"],
      ["http://example.com/a/x", "a", "2"],
    ]
    const encodedAttributes = sorted.map((parts) => Buffer.concat([Buffer.from([5]), ...parts.map(encodeString)]))
    const expected = sha1([
      Buffer.from([1]),
      encodeString(ADEPT_NAMESPACE),
      encodeString("test"),
      ...encodedAttributes,
      Buffer.from([2, 3]),
    ])

    expect(hash(xml ?? "")).toBe(expected)
    expect(hash(reversedXml ?? "")).toBe(expected)
  })

  it("should skip comments and processing instructions", () => {
    const withComments = `<a xmlns="http://ns.adobe.com/adept"><!-- one --><b><?two x?><c>1</c><!-- three --></b></a>`

    expect(hash(withComments)).toBe(hash(`<a xmlns="http://ns.adobe.com/adept"><b><c>1</c></b></a>`))
  })

  it("should hash the text around a comment as one piece", () => {
    expect(hashTitle("Book <!-- comment --> title")).toBe(hashTitle("Book  title"))
  })

  it("should only skip hmac and signature in the ADEPT namespace", () => {
    expect(hashTitle("<signature>x</signature><hmac>x</hmac>")).toBe(hashTitle(""))
    expect(hashTitle(`<signature xmlns="urn:other">x</signature>`)).not.toBe(hashTitle(""))
  })

  describe("trimming", () => {
    it("should trim XML whitespace", () => {
      expect(hashTitle(" \t\n&#13;Book title&#13;\n\t ")).toBe(buildTitleHash("Book title"))
      expect(hashTitle(" \t\n&#13; ")).toBe(buildTitleHash(""))
    })

    it.each(JAVA_WHITESPACE)("should trim U+%s, which Java counts as whitespace", (codePoint) => {
      const character = toCharacter(codePoint)

      expect(hashTitle(`${character} Book title ${character}`)).toBe(buildTitleHash("Book title"))
      expect(hashTitle(character)).toBe(buildTitleHash(""))
    })

    it.each(OTHER_WHITESPACE)("should keep U+%s, which Java doesn't", (codePoint) => {
      const character = toCharacter(codePoint)

      expect(hashTitle(` ${character}Book title${character}\n`)).toBe(
        buildTitleHash(`${character}Book title${character}`),
      )
      expect(hashTitle(character)).toBe(buildTitleHash(character))
    })

    it("should stop at the first character that isn't whitespace", () => {
      expect(hashTitle("\u3000\u00A0Book title\u00A0\u3000")).toBe(buildTitleHash("\u00A0Book title\u00A0"))
    })
  })
})

describe("signDocument", () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })

  it("should add a signature that the public key opens to the document's hash", () => {
    const document = {
      name: "adept:test",
      attributes: { "xmlns:adept": ADEPT_NAMESPACE },
      children: [{ name: "adept:user", children: [`Tom & "J\u00E9r\u00F4me"\r\n <1>`] }],
    }

    const signed = expectValue(signDocument(document, privateKey))
    const root = expectValue(parseXml(signed))
    const signature = Buffer.from(expectValue(readText(root, ADEPT_NAMESPACE, "signature")), "base64")

    expect(signed).toStartWith(`<?xml version="1.0"?>`)
    expect(root.children.at(-1)).toMatchObject({ name: "signature" })

    const opened = publicDecrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, signature)

    expect(opened.toString("hex")).toBe(hashElement(root).toString("hex"))
  })

  it("should refuse text that XML can't hold", () => {
    const document = { name: "adept:test", attributes: { "xmlns:adept": ADEPT_NAMESPACE }, children: ["\u0001"] }

    expect(signDocument(document, privateKey)).toBeInstanceOf(Error)
  })
})
