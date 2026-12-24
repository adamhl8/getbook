import { describe, expect, it } from "bun:test"
import { Buffer } from "node:buffer"

import type { TestFile } from "#__tests__/locked-epub.ts"
import {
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
import { readArchive } from "#epub/archive.ts"
import { checkEpub } from "#epub/check.ts"

const PLAIN_PAGE: TestFile = { path: PAGE.path, data: PAGE.data }

/** Unlocks a book that has no DRM, so only the check can find something wrong with it. */
const unlockPlain = async (...files: TestFile[]) => unlockEpub(await zipFiles([MIMETYPE, ...files]), undefined)

describe("checking an unlocked epub", () => {
  it("should accept a good epub without warnings", async () => {
    const { warnings } = expectValue(await unlockPlain(CONTAINER, buildPackageFile(), PLAIN_PAGE))

    expect(warnings).toStrictEqual([])
  })

  it("should resolve links with %20, a fragment, and ../", async () => {
    const pages = ["text/a%20b.xhtml#start", "../other/c.xhtml", "./d.xhtml"]
    const files = ["OEBPS/text/a b.xhtml", "other/c.xhtml", "OEBPS/d.xhtml"].map((path) => ({ path, data: "<html/>" }))

    const { warnings } = expectValue(await unlockPlain(CONTAINER, buildPackageFile({ pages }), ...files))

    expect(warnings).toStrictEqual([])
  })

  it("should warn about a missing page", async () => {
    const pages = ["page.xhtml", "gone.xhtml"]

    const { warnings } = expectValue(await unlockPlain(CONTAINER, buildPackageFile({ pages }), PLAIN_PAGE))

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("'OEBPS/gone.xhtml'")
  })

  it("should warn about a page the manifest doesn't have", async () => {
    const { path, data } = buildPackageFile()
    const packageFile = { path, data: data.toString().replace('idref="p0"', 'idref="unknown"') }

    const { warnings } = expectValue(await unlockPlain(CONTAINER, packageFile, PLAIN_PAGE))

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("'unknown'")
  })

  it("should warn about a page that isn't valid XML, and still return the book", async () => {
    const page = { path: PAGE.path, data: "<html><br></html>" }

    const { bytes, warnings } = expectValue(await unlockPlain(CONTAINER, buildPackageFile(), page))

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(`'${PAGE.path}'`)
    expect(bytes.length).toBeGreaterThan(0)
  })

  it("should add its warnings to the ones from unlocking", async () => {
    const files = [MIMETYPE, CONTAINER, buildPackageFile({ pages: ["page.xhtml", "gone.xhtml"] }), PAGE]
    const listed = [PAGE.path, "OEBPS/gone.xhtml"].map((path) => ({ path, algorithm: PAGE.lock ?? "" }))
    const { bytes, bookKey } = await makeLockedEpub({ files, listed })

    const { warnings } = expectValue(await unlockEpub(bytes, bookKey))

    expect(warnings).toHaveLength(2)
  })

  it("should say why a page can't be read", async () => {
    const page = { path: PAGE.path, data: `<?xml version="1.0" encoding="windows-1252"?><html/>` }

    const { warnings } = expectValue(await unlockPlain(CONTAINER, buildPackageFile(), page))

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("Unsupported encoding 'windows-1252'")
  })

  it("should refuse a zip without container.xml, because it isn't an epub", async () => {
    const unlocked = await unlockPlain(buildPackageFile(), PLAIN_PAGE)

    expect(expectMessage(unlocked)).toContain("'META-INF/container.xml'")
  })

  it.each([
    { name: "without its OPF", files: [CONTAINER], message: "'OEBPS/content.opf'" },
    {
      name: "with an OPF that isn't valid XML",
      files: [CONTAINER, { path: "OEBPS/content.opf", data: "<package>Tom & Jerry</package>" }],
      message: "failed to read 'OEBPS/content.opf'",
    },
    {
      name: "with an OPF that has an undeclared prefix",
      files: [CONTAINER, { path: "OEBPS/content.opf", data: "<package><dc:title/></package>" }],
      message: "'dc'",
    },
    {
      name: "with a container.xml that names no OPF",
      files: [{ path: CONTAINER.path, data: "<container/>" }],
      message: "doesn't name the book's package file",
    },
  ])("should only warn about a book $name", async ({ files, message }) => {
    const { warnings } = expectValue(await unlockPlain(...files, PLAIN_PAGE))

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(message)
  })
})

describe("a file that's locked without being compressed, and isn't listed", () => {
  it.each([CONTAINER, buildPackageFile(), PLAIN_PAGE])("should be refused when it's $path", async (lockedFile) => {
    const image: TestFile = { path: "cover.jpg", data: "cover", lock: COMPRESSED }
    const files = [CONTAINER, buildPackageFile(), PLAIN_PAGE].map((file): TestFile =>
      file.path === lockedFile.path ? { path: file.path, data: file.data, lock: UNCOMPRESSED } : file,
    )
    const listed = [{ path: image.path, algorithm: COMPRESSED }]
    const { bytes, bookKey } = await makeLockedEpub({ files: [MIMETYPE, ...files, image], listed })
    const unlisted = await makeLockedEpub({ files: [MIMETYPE, ...files], listed: [] })

    expect(expectMessage(await unlockEpub(bytes, bookKey))).toContain(`'${lockedFile.path}' is still locked`)
    expect(expectMessage(await unlockEpub(unlisted.bytes, undefined))).toContain("is still locked")
  })

  it("should be refused when it's a page named .xht", async () => {
    const page: TestFile = { path: "OEBPS/page.xht", data: PAGE.data, lock: UNCOMPRESSED }
    const files = [MIMETYPE, CONTAINER, buildPackageFile({ pages: ["page.xht"] }), page]
    const { bytes, bookKey } = await makeLockedEpub({ files, listed: [] })

    expect(expectMessage(await unlockEpub(bytes, bookKey))).toContain("'OEBPS/page.xht' is still locked")
  })

  it.each([
    ["an empty page", ""],
    ["a page in UTF-16", Buffer.from(`\u{FEFF}${"<html></html>".padEnd(31)}`, "utf16le")],
    ["a page that starts with whitespace", "\n<html><br></html>".padEnd(32)],
    ["a page with two byte order marks", Buffer.from(`\u{FEFF}\u{FEFF}${"<html></html>".padEnd(26)}`)],
  ])("should not be confused with %s", async (_, data) => {
    const page = { path: PAGE.path, data }

    expectValue(await unlockPlain(CONTAINER, buildPackageFile(), page))
  })

  it.each(["__MACOSX/OEBPS/._page.xhtml", "._content.opf"])("should not be confused with macOS's %s", async (path) => {
    // The first bytes of every file like this, padded to a length that a locked file can have.
    const data = Buffer.concat([Buffer.from("0005160700020000", "hex"), Buffer.alloc(168)])

    const { warnings } = expectValue(await unlockPlain(CONTAINER, buildPackageFile(), PLAIN_PAGE, { path, data }))

    expect(warnings).toStrictEqual([])
  })
})

describe("checkEpub", () => {
  it("should refuse a book that differs from what was meant to be written", async () => {
    const files = [MIMETYPE, CONTAINER, buildPackageFile(), PLAIN_PAGE]
    const bytes = await zipFiles(files)
    const expected = expectValue(await readArchive(bytes))
    const changed = expected.map(({ path, data, modified }) => ({
      path,
      data: path === PAGE.path ? Buffer.from("<html/>") : data,
      modified,
    }))

    expect(await checkEpub(bytes, expected)).toStrictEqual([])

    const changedResult = await checkEpub(bytes, changed)
    const missingResult = await checkEpub(bytes, expected.slice(1))

    expect(expectMessage(changedResult)).toContain(`'${PAGE.path}'`)
    expect(expectMessage(missingResult)).toContain("'mimetype'")
  })

  it("should refuse bytes that aren't a zip", async () => {
    const checked = await checkEpub(Buffer.from("hello"), [])

    expect(expectMessage(checked)).toContain("isn't an epub")
  })
})
