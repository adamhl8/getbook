import { describe, expect, it } from "bun:test"
import { Buffer } from "node:buffer"
import { randomBytes } from "node:crypto"
import { deflateRawSync } from "node:zlib"

import { CryptoHasher } from "bun"

import type { TestFile } from "#__tests__/locked-epub.ts"
import { buildPackageFile, COMPRESSED, CONTAINER, makeLockedEpub, MIMETYPE, PAGE } from "#__tests__/locked-epub.ts"
import { expectMessage, expectValue } from "#__tests__/results.ts"
import { unlockEpub } from "#epub.ts"
import { readArchive } from "#epub/archive.ts"

const IDPF = "http://www.idpf.org/2008/embedding"
const ADOBE = "http://ns.adobe.com/pdf/enc#RC"
const FONT_PATH = "OEBPS/font.otf"
const FONT = Buffer.concat([Buffer.from("OTTO"), randomBytes(3000)])

const UUID = "12345678-1234-5678-9abc-123456789abc"
const IDENTIFIER = `<dc:identifier id="id">urn:uuid:${UUID}</dc:identifier>`

const obfuscate = (data: Buffer, key: Buffer, length: number) =>
  // oxlint-disable-next-line no-bitwise - fonts are obfuscated with XOR
  Buffer.from(data.map((byte, index) => (index < length ? byte ^ (key[index % key.length] ?? 0) : byte)))

const obfuscateIdpf = (data: Buffer, identifier: string) =>
  obfuscate(data, Buffer.from(new CryptoHasher("sha1").update(identifier).digest()), 1040)

const obfuscateAdobe = (data: Buffer, keyHex: string) => obfuscate(data, Buffer.from(keyHex, "hex"), 1024)

interface FontBook {
  algorithm: string
  data: Buffer
  identifiers?: string
  /** `undefined` when the package doesn't name one. */
  uniqueIdentifier?: string | undefined
  isLocked?: boolean
}

const unlockFontBook = async (book: FontBook) => {
  const { algorithm, data, identifiers = IDENTIFIER, isLocked = false } = book
  const uniqueIdentifier = "uniqueIdentifier" in book ? book.uniqueIdentifier : "id"
  const packageFile = buildPackageFile({
    identifiers,
    ...(uniqueIdentifier !== undefined && { uniqueIdentifier }),
  })
  const font: TestFile = { path: FONT_PATH, data, ...(isLocked && { lock: COMPRESSED }) }
  const { bytes, bookKey } = await makeLockedEpub({
    files: [MIMETYPE, CONTAINER, packageFile, PAGE, font],
    listed: [
      { path: PAGE.path, algorithm: COMPRESSED },
      { path: FONT_PATH, algorithm },
      ...(isLocked ? [{ path: FONT_PATH, algorithm: COMPRESSED }] : []),
    ],
  })
  return unlockEpub(bytes, bookKey)
}

const restoreFrom = async (book: FontBook) => {
  const { bytes } = expectValue(await unlockFontBook(book))
  const entries = expectValue(await readArchive(bytes))
  return entries.find(({ path }) => path === FONT_PATH)?.data.toString("base64")
}

const EXPECTED = FONT.toString("base64")

describe.each([
  { name: "IDPF", algorithm: IDPF, scramble: (data: Buffer) => obfuscateIdpf(data, `urn:uuid:${UUID}`) },
  { name: "Adobe", algorithm: ADOBE, scramble: (data: Buffer) => obfuscateAdobe(data, UUID.replaceAll("-", "")) },
])("restoring a font with the $name algorithm", ({ algorithm, scramble }) => {
  it("should restore a font", async () => {
    expect(await restoreFrom({ algorithm, data: scramble(FONT) })).toBe(EXPECTED)
  })

  it("should restore a font shorter than the obfuscated part", async () => {
    const shortFont = FONT.subarray(0, 100)

    const restored = await restoreFrom({ algorithm, data: scramble(shortFont) })

    expect(restored).toBe(shortFont.toString("base64"))
  })

  it("should restore a font compressed before it was obfuscated", async () => {
    const data = scramble(deflateRawSync(FONT))

    expect(await restoreFrom({ algorithm, data })).toBe(EXPECTED)
  })

  it("should restore a font compressed after it was obfuscated", async () => {
    const data = deflateRawSync(scramble(FONT))

    expect(await restoreFrom({ algorithm, data })).toBe(EXPECTED)
  })

  it("should restore a font that is also encrypted", async () => {
    expect(await restoreFrom({ algorithm, data: scramble(FONT), isLocked: true })).toBe(EXPECTED)
  })

  it.each([
    ["isn't obfuscated after all", FONT],
    ["is only compressed", deflateRawSync(FONT)],
  ])("should keep a listed font that %s", async (_, data) => {
    expect(await restoreFrom({ algorithm, data, identifiers: "" })).toBe(EXPECTED)
  })

  it("should restore a font whose key is another one of the book's IDs", async () => {
    const identifiers = `<dc:identifier id="other">urn:uuid:${UUID.replace("1234", "4321")}</dc:identifier>
      <dc:identifier id="isbn">9780000000000</dc:identifier>${IDENTIFIER}`

    expect(await restoreFrom({ algorithm, data: scramble(FONT), identifiers, uniqueIdentifier: "isbn" })).toBe(EXPECTED)
  })

  it("should refuse a font when the book has no ID", async () => {
    const message = expectMessage(await unlockFontBook({ algorithm, data: scramble(FONT), identifiers: "" }))

    expect(message).toContain(`failed to restore the font '${FONT_PATH}'`)
    expect(message).toContain("ID")
  })

  it("should refuse a font when the book's ID was changed", async () => {
    const identifiers = IDENTIFIER.replace("1234", "4321")

    const message = expectMessage(await unlockFontBook({ algorithm, data: scramble(FONT), identifiers }))

    expect(message).toContain(`failed to restore the font '${FONT_PATH}'`)
    expect(message).toContain("ID")
  })
})

describe("the keys from the book's IDs", () => {
  it("should ignore the whitespace in an ID", async () => {
    const identifiers = "<dc:identifier> one\n</dc:identifier>"

    expect(await restoreFrom({ algorithm: IDPF, data: obfuscateIdpf(FONT, "one"), identifiers })).toBe(EXPECTED)
  })

  it("should repeat a short ID for Adobe's algorithm", async () => {
    const identifiers = "<dc:identifier>01234567-89ab-cdef</dc:identifier>"
    const data = obfuscateAdobe(FONT, "0123456789abcdef0123456789abcdef")

    expect(await restoreFrom({ algorithm: ADOBE, data, identifiers })).toBe(EXPECTED)
  })

  it.each(["0123456789abcde", "not-a-hexadecimal-number"])("should not use %s for Adobe's algorithm", async (id) => {
    const identifiers = `<dc:identifier>${id}</dc:identifier>`
    const data = obfuscateAdobe(FONT, UUID.replaceAll("-", ""))

    expect(expectMessage(await unlockFontBook({ algorithm: ADOBE, data, identifiers }))).toContain("ID")
  })
})

const unlockWithBrokenPackage = async (data: Buffer) => {
  const files = [MIMETYPE, CONTAINER, { path: "OEBPS/content.opf", data: "<package>" }, { path: FONT_PATH, data }]
  const { bytes, bookKey } = await makeLockedEpub({ files, listed: [{ path: FONT_PATH, algorithm: IDPF }] })
  return unlockEpub(bytes, bookKey)
}

describe("a font in a book whose OPF isn't valid XML", () => {
  it("should be kept when it isn't obfuscated", async () => {
    const { warnings } = expectValue(await unlockWithBrokenPackage(FONT))

    expect(warnings).toHaveLength(1)
  })

  it("should be refused when it's obfuscated, and say why its key is missing", async () => {
    const message = expectMessage(await unlockWithBrokenPackage(obfuscateIdpf(FONT, "one")))

    expect(message).toContain(`failed to restore the font '${FONT_PATH}'`)
    expect(message).toContain("failed to read 'OEBPS/content.opf'")
  })
})

describe("a listed font that's gone", () => {
  it("should be refused", async () => {
    const { bytes, bookKey } = await makeLockedEpub({
      files: [MIMETYPE, CONTAINER, buildPackageFile(), PAGE],
      listed: [
        { path: PAGE.path, algorithm: COMPRESSED },
        { path: FONT_PATH, algorithm: IDPF },
      ],
    })

    expect(expectMessage(await unlockEpub(bytes, bookKey))).toContain(`'${FONT_PATH}'`)
  })
})
