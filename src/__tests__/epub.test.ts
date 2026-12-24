import { describe, expect, it } from "bun:test"
import { Buffer } from "node:buffer"
import { randomBytes } from "node:crypto"
import { deflateRawSync } from "node:zlib"

import type { ListedFile, TestFile } from "#__tests__/locked-epub.ts"
import {
  BASE_FILES,
  buildPackageFile,
  COMPRESSED,
  CONTAINER,
  makeLockedEpub,
  MIMETYPE,
  PAGE,
  UNCOMPRESSED,
  zipFiles,
} from "#__tests__/locked-epub.ts"
import { expectMessage, expectValue } from "#__tests__/results.ts"
import { unlockEpub } from "#epub.ts"
import type { ArchiveEntry } from "#epub/archive.ts"
import { readArchive } from "#epub/archive.ts"

const LISTED_PAGE: ListedFile = { path: PAGE.path, algorithm: COMPRESSED }

const unlock = async (files: TestFile[], options: { listed?: ListedFile[]; marksUtf8?: boolean } = {}) => {
  const { bytes, bookKey } = await makeLockedEpub({ files, ...options })
  return unlockEpub(bytes, bookKey)
}

const readFiles = async (bytes: Buffer): Promise<ArchiveEntry[]> => expectValue(await readArchive(bytes))

const toContents = (files: { path: string; data: string | Buffer }[]) =>
  files.map(({ path, data }) => [path, Buffer.from(data).toString("base64")])

describe("unlockEpub", () => {
  it("should restore every file, and leave out what described the DRM", async () => {
    const files: TestFile[] = [
      ...BASE_FILES,
      { path: "OEBPS/video.mp4", data: randomBytes(5000), lock: UNCOMPRESSED },
      { path: "OEBPS/image.jpg", data: randomBytes(5000), lock: COMPRESSED },
      { path: "OEBPS/empty.css", data: "", lock: COMPRESSED },
      { path: "OEBPS/plain.css", data: "p {}" },
    ]

    const { bytes, warnings } = expectValue(await unlock(files))

    expect(toContents(await readFiles(bytes))).toStrictEqual(toContents(files))
    expect(warnings).toStrictEqual([])
  })

  it("should keep the order and the dates of the files", async () => {
    const modified = new Date(2001, 1, 3, 4, 5, 6)
    const files = [...BASE_FILES, { path: "a.css", data: "", modified }]

    const { bytes } = expectValue(await unlock(files))
    const entries = await readFiles(bytes)

    expect(entries.map((entry) => entry.path)).toStrictEqual(files.map((file) => file.path))
    expect(entries.at(-1)?.modified).toStrictEqual(modified)
  })

  it("should put an uncompressed mimetype first", async () => {
    const { bytes } = expectValue(await unlock([CONTAINER, buildPackageFile(), PAGE, MIMETYPE]))

    expect(bytes.subarray(30, 58).toString()).toBe("mimetypeapplication/epub+zip")
  })

  it("should add a missing mimetype", async () => {
    const { bytes } = expectValue(await unlock([CONTAINER, buildPackageFile(), PAGE]))

    expect(bytes.subarray(30, 58).toString()).toBe("mimetypeapplication/epub+zip")
  })

  it("should replace a mimetype that isn't exactly the right text", async () => {
    const files = [{ path: "mimetype", data: "application/epub+zip\r\n" }, CONTAINER, buildPackageFile()]
    const plainPage = { path: PAGE.path, data: PAGE.data }

    const locked = expectValue(await unlock([...files, PAGE]))
    const plain = expectValue(await unlockEpub(await zipFiles([...files, plainPage]), undefined))

    expect(locked.bytes.subarray(30, 60).toString()).toBe("mimetypeapplication/epub+zipPK")
    expect(plain.bytes.subarray(30, 60).toString()).toBe("mimetypeapplication/epub+zipPK")
  })

  it.each([
    { name: "a percent-encoded path", path: "OEBPS/a b.xhtml", listedPath: "OEBPS/a%20b.xhtml", marksUtf8: true },
    { name: "a stray percent sign", path: "OEBPS/100%.xhtml", listedPath: "OEBPS/100%.xhtml", marksUtf8: true },
    { name: "a name marked as UTF-8", path: "caf\u{E9}.xhtml", listedPath: "caf\u{E9}.xhtml", marksUtf8: true },
    { name: "a name not marked as UTF-8", path: "caf\u{E9}.xhtml", listedPath: "caf\u{E9}.xhtml", marksUtf8: false },
  ])("should match $name", async ({ path, listedPath, marksUtf8 }) => {
    const files = [...BASE_FILES, { path, data: "<html/>", lock: COMPRESSED } satisfies TestFile]
    const listed = [LISTED_PAGE, { path: listedPath, algorithm: COMPRESSED }]

    const { bytes, warnings } = expectValue(await unlock(files, { listed, marksUtf8 }))

    expect(toContents(await readFiles(bytes))).toStrictEqual(toContents(files))
    expect(warnings).toStrictEqual([])
  })

  it("should unlock a file that's listed twice only once", async () => {
    const { bytes } = expectValue(await unlock(BASE_FILES, { listed: [LISTED_PAGE, LISTED_PAGE] }))

    expect(toContents(await readFiles(bytes))).toStrictEqual(toContents(BASE_FILES))
  })

  it("should return a book without protection byte for byte", async () => {
    const download = await zipFiles([MIMETYPE, CONTAINER, buildPackageFile(), { ...PAGE, data: "<html/>" }])

    const withoutKey = expectValue(await unlockEpub(download, undefined))
    const withKey = expectValue(await unlockEpub(download, randomBytes(16)))

    expect(withoutKey.bytes.equals(download)).toBe(true)
    expect(withKey.bytes.equals(download)).toBe(true)
  })

  it("should warn about a listed file that's gone", async () => {
    const listed = [LISTED_PAGE, { path: "OEBPS/gone.xhtml", algorithm: COMPRESSED }]

    const { warnings } = expectValue(await unlock(BASE_FILES, { listed }))

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("'OEBPS/gone.xhtml'")
  })

  it("should refuse a listed file that's locked under another name", async () => {
    const files: TestFile[] = [...BASE_FILES, { path: "OEBPS/renamed.xhtml", data: "<html/>", lock: COMPRESSED }]
    const listed = [LISTED_PAGE, { path: "OEBPS/original.xhtml", algorithm: COMPRESSED }]

    expect(expectMessage(await unlock(files, { listed }))).toContain("'OEBPS/renamed.xhtml' is still locked")
  })

  it("should refuse a locked file that the book doesn't list", async () => {
    const files: TestFile[] = [...BASE_FILES, { path: "cover.jpg", data: randomBytes(500), lock: COMPRESSED }]

    const someListed = await unlock(files, { listed: [LISTED_PAGE] })
    const noneListed = await unlock(files, { listed: [] })

    expect(expectMessage(someListed)).toContain("'cover.jpg' is still locked")
    expect(expectMessage(noneListed)).toContain("is still locked")
  })

  it("should not mistake unlocked data that inflates by chance for a locked file", async () => {
    // Bytes after the end of the compressed data show that nothing was locked here.
    const chance = Buffer.concat([deflateRawSync("hello"), Buffer.from("more")])
    const files: TestFile[] = [...BASE_FILES, { path: "image.jpg", data: chance, lock: UNCOMPRESSED }]

    const { warnings } = expectValue(await unlock(files, { listed: [LISTED_PAGE] }))

    expect(warnings).toStrictEqual([])
  })

  it("should accept a name that starts with a slash", async () => {
    const files = [...BASE_FILES, { path: "/extra.css", data: "p {}" }]

    const { bytes } = expectValue(await unlock(files))

    expect(toContents(await readFiles(bytes))).toStrictEqual(toContents(files))
  })

  it("should keep the last of two files with the same name", async () => {
    const { bytes, bookKey } = await makeLockedEpub({
      files: [...BASE_FILES, { path: "one.css", data: "old" }, { path: "two.css", data: "new" }],
    })
    for (let index = bytes.indexOf("two.css"); index !== -1; index = bytes.indexOf("two.css"))
      bytes.write("one.css", index)

    const unlocked = expectValue(await unlockEpub(bytes, bookKey))

    const expected = [...BASE_FILES, { path: "one.css", data: "new" }]

    expect(toContents(await readFiles(unlocked.bytes))).toStrictEqual(toContents(expected))
  })

  it("should refuse a listed file that's gone when there's no key to look for it with", async () => {
    const listed = [{ path: "OEBPS/gone.xhtml", algorithm: COMPRESSED }]
    const { bytes } = await makeLockedEpub({ files: [MIMETYPE, CONTAINER, buildPackageFile()], listed })

    expect(expectMessage(await unlockEpub(bytes, undefined))).toContain("'OEBPS/gone.xhtml'")
  })

  it("should refuse a missing uncompressed file", async () => {
    const listed = [LISTED_PAGE, { path: "OEBPS/gone.mp4", algorithm: UNCOMPRESSED }]

    expect(expectMessage(await unlock(BASE_FILES, { listed }))).toContain("'OEBPS/gone.mp4'")
  })

  it.each(["damaged.xhtml", "cover.jpg", "font.otf", "style.css"])("should refuse a damaged %s", async (path) => {
    const damaged: TestFile = { path, data: randomBytes(500), lock: COMPRESSED, key: randomBytes(16) }

    expect(expectMessage(await unlock([...BASE_FILES, damaged]))).toContain(`failed to unlock '${path}'`)
  })

  it("should refuse a locked file that's cut off", async () => {
    // The file isn't locked at all, so it can't be the length of a locked one.
    const files = [...BASE_FILES, { path: "short.css", data: "p {}" }]
    const listed = [LISTED_PAGE, { path: "short.css", algorithm: COMPRESSED }]

    expect(expectMessage(await unlock(files, { listed }))).toContain("failed to unlock 'short.css'")
  })

  it("should refuse data that doesn't inflate", async () => {
    const files: TestFile[] = [...BASE_FILES, { path: "raw.jpg", data: Buffer.alloc(500, 255), lock: UNCOMPRESSED }]
    const listed = [LISTED_PAGE, { path: "raw.jpg", algorithm: COMPRESSED }]

    expect(expectMessage(await unlock(files, { listed }))).toContain("failed to unlock 'raw.jpg'")
  })

  it("should refuse an unknown algorithm", async () => {
    const message = expectMessage(await unlock(BASE_FILES, { listed: [{ path: PAGE.path, algorithm: "urn:new" }] }))

    expect(message).toContain(`'${PAGE.path}'`)
    expect(message).toContain("'urn:new'")
  })

  it("should refuse a locked book without a key", async () => {
    const { bytes } = await makeLockedEpub({ files: BASE_FILES })

    expect(expectMessage(await unlockEpub(bytes, undefined))).toContain("didn't send its key")
  })

  it("should refuse an encryption.xml it can't read", async () => {
    const encryptionFile = { path: "META-INF/encryption.xml", data: "<encryption>" }
    const withoutPath = {
      ...encryptionFile,
      data: `<encryption><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"/></encryption>`,
    }

    const invalid = await unlockEpub(await zipFiles([...BASE_FILES, encryptionFile]), randomBytes(16))
    const incomplete = await unlockEpub(await zipFiles([...BASE_FILES, withoutPath]), randomBytes(16))

    expect(expectMessage(invalid)).toContain("encryption.xml")
    expect(expectMessage(incomplete)).toContain("encryption.xml")
  })

  it("should refuse an entry whose CRC is wrong", async () => {
    const download = await zipFiles(BASE_FILES)
    // The mimetype isn't compressed, so changing a letter leaves everything but its CRC valid.
    download.write("X", download.indexOf("application/epub+zip"))

    expect(expectMessage(await unlockEpub(download, undefined))).toContain("'mimetype'")
  })

  it.each([
    ["a PDF", "%PDF-1.7 and so on", "a PDF"],
    ["a web page", "\n<!DOCTYPE html><html></html>", "a web page"],
    ["something unknown", "hello", "isn't an epub"],
  ])("should say that %s isn't an epub", async (_, content, description) => {
    const message = expectMessage(await unlockEpub(Buffer.from(content), undefined))

    expect(message).toContain("isn't an epub")
    expect(message).toContain(description)
  })

  it("should refuse a zip that's cut off", async () => {
    const download = await zipFiles(BASE_FILES)

    const unlocked = await unlockEpub(download.subarray(0, 200), undefined)

    expect(expectMessage(unlocked)).toContain("failed to read the epub")
  })
})
