import { Buffer } from "node:buffer"
import { randomBytes } from "node:crypto"
import { deflateRawSync } from "node:zlib"

import { configure, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"

import { encryptWithLeadingIv } from "#adept/keys.ts"

configure({ useWebWorkers: false })

export const COMPRESSED = "http://www.w3.org/2001/04/xmlenc#aes128-cbc"
export const UNCOMPRESSED = "http://ns.adobe.com/adept/xmlenc#aes128-cbc-uncompressed"

export interface TestFile {
  path: string
  data: string | Buffer
  /** The algorithm to lock the file with. */
  lock?: typeof COMPRESSED | typeof UNCOMPRESSED
  /** Another key than the book's to lock the file with. */
  key?: Buffer
  modified?: Date
}

export interface ListedFile {
  path: string
  algorithm: string
}

export interface LockedEpubOptions {
  files: TestFile[]
  /** What `encryption.xml` lists. The default is every locked file under its own path. */
  listed?: ListedFile[]
  /** Whether the zip marks its names as UTF-8. */
  marksUtf8?: boolean
}

export const MIMETYPE: TestFile = { path: "mimetype", data: "application/epub+zip" }

export const CONTAINER: TestFile = {
  path: "META-INF/container.xml",
  data: `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles></container>`,
}

export interface PackageParts {
  /** The `dc:identifier` elements. */
  identifiers?: string
  uniqueIdentifier?: string
  /** The links of the pages in the reading order. */
  pages?: string[]
}

export const buildPackageFile = (parts: PackageParts = {}): TestFile => {
  const { identifiers = "", uniqueIdentifier, pages = ["page.xhtml"] } = parts
  const uniqueAttribute = uniqueIdentifier === undefined ? "" : ` unique-identifier="${uniqueIdentifier}"`
  const items = pages.map((href, index) => `<item id="p${index}" href="${href}" media-type="application/xhtml+xml"/>`)
  const itemrefs = pages.map((_, index) => `<itemref idref="p${index}"/>`)
  return {
    path: "OEBPS/content.opf",
    data: `<package xmlns="http://www.idpf.org/2007/opf"${uniqueAttribute}>
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">${identifiers}</metadata>
      <manifest>${items.join("")}</manifest><spine>${itemrefs.join("")}</spine>
    </package>`,
  }
}

export const PAGE: TestFile = { path: "OEBPS/page.xhtml", data: "<html><p>hello</p></html>", lock: COMPRESSED }

/** The files every test book has, with one locked page. */
export const BASE_FILES: TestFile[] = [MIMETYPE, CONTAINER, buildPackageFile(), PAGE]

const lockFile = ({ data, lock, key }: TestFile, bookKey: Buffer): Buffer => {
  const bytes = Buffer.from(data)
  if (lock === undefined) return bytes
  return encryptWithLeadingIv(lock === COMPRESSED ? deflateRawSync(bytes) : bytes, key ?? bookKey)
}

const buildEncryptionFile = (listed: ListedFile[]): TestFile => {
  const entries = listed.map(
    ({ path, algorithm }) => `<EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#">
      <EncryptionMethod Algorithm="${algorithm}"/>
      <CipherData><CipherReference URI="${path}"/></CipherData>
    </EncryptedData>`,
  )
  const data = `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">${entries.join("")}</encryption>`
  return { path: "META-INF/encryption.xml", data }
}

const DEFAULT_MODIFIED = new Date(2020, 0, 2, 3, 4, 6)

/** Zips files as they are. A `mimetype` is stored uncompressed, like in a real epub. */
export const zipFiles = async (files: TestFile[], marksUtf8 = true): Promise<Buffer> => {
  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    extendedTimestamp: false,
    useUnicodeFileNames: marksUtf8,
    ...(!marksUtf8 && { encodeText: (text: string) => new Uint8Array(Buffer.from(text)) }),
  })
  for (const { path, data, modified = DEFAULT_MODIFIED } of files) {
    const level = path === "mimetype" ? 0 : 9
    const bytes = new Uint8Array(Buffer.from(data))
    // oxlint-disable-next-line no-await-in-loop - the order of the entries matters
    await writer.add(path, new Uint8ArrayReader(bytes), { lastModDate: modified, level })
  }
  return Buffer.from(await writer.close())
}

/** Makes an epub like a store sends it, locked with a new key. */
export const makeLockedEpub = async (options: LockedEpubOptions): Promise<{ bytes: Buffer; bookKey: Buffer }> => {
  const { files, marksUtf8 } = options
  const bookKey = randomBytes(16)
  const listed =
    options.listed
    ?? files.flatMap(({ path, lock }): ListedFile[] => (lock === undefined ? [] : [{ path, algorithm: lock }]))
  const lockedFiles = files.map((file) => ({
    path: file.path,
    data: lockFile(file, bookKey),
    modified: file.modified ?? DEFAULT_MODIFIED,
  }))
  const rights = { path: "META-INF/rights.xml", data: "<rights/>" }

  return { bytes: await zipFiles([...lockedFiles, rights, buildEncryptionFile(listed)], marksUtf8), bookKey }
}
