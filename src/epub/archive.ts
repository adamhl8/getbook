import { Buffer } from "node:buffer"

import { configure, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js"
import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

configure({ useWebWorkers: false })

export interface ArchiveEntry {
  path: string
  data: Buffer
  modified: Date
}

export const MIMETYPE_PATH = "mimetype"

const ZIP_SIGNATURE = "PK"

/** How the start of a file gives away what it is. */
const KNOWN_CONTENT = [
  { start: "%PDF", description: "a PDF" },
  { start: "<", description: "a web page or XML" },
]

const describeContent = (bytes: Buffer): string | undefined => {
  const text = bytes.subarray(0, 100).toString("latin1").trimStart()
  return KNOWN_CONTENT.find(({ start }) => text.startsWith(start))?.description
}

/** Reads every file of a zip, and checks each one's CRC. */
export const readArchive = async (bytes: Buffer): Promise<Result<ArchiveEntry[]>> => {
  if (!bytes.toString("latin1", 0, ZIP_SIGNATURE.length).startsWith(ZIP_SIGNATURE)) {
    const description = describeContent(bytes)
    const detail = description === undefined ? "" : `, it looks like ${description}`
    return err(`the file isn't an epub${detail}`, undefined)
  }

  // Accept unusual zips, because nothing is extracted to disk and refusing one would cost a claimed book.
  const options = { checkCrc32: true, strictness: "tolerant" } as const
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)), options)
  const zipEntries = await attempt(async () => reader.getEntries())
  if (isErr(zipEntries)) return err("failed to read the epub", zipEntries)

  // The last of several entries with the same name counts, like in other zip tools.
  const entries = new Map<string, ArchiveEntry>()
  for (const entry of zipEntries) {
    if (entry.directory) continue
    // oxlint-disable-next-line no-await-in-loop - reading is CPU work, which gains nothing from running at once
    const data = await attempt(async () => entry.getData(new Uint8ArrayWriter()))
    if (isErr(data)) return err(`failed to read '${entry.filename}' from the epub`, data)
    entries.set(entry.filename, { path: entry.filename, data: Buffer.from(data), modified: entry.lastModDate })
  }
  return [...entries.values()]
}

/** Writes a zip with the entries in the given order. */
export const writeArchive = async (entries: ArchiveEntry[]): Promise<Result<Buffer>> => {
  const bytes = await attempt(async () => {
    const writer = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false, dataDescriptor: false })
    for (const { path, data, modified } of entries) {
      // The epub format requires an uncompressed mimetype, so that apps can recognize the file by its first bytes.
      const level = path === MIMETYPE_PATH ? 0 : 9
      // oxlint-disable-next-line no-await-in-loop - the order of the entries matters
      await writer.add(path, new Uint8ArrayReader(new Uint8Array(data)), { lastModDate: modified, level })
    }
    return writer.close()
  })
  return isErr(bytes) ? err("failed to write the epub", bytes) : Buffer.from(bytes)
}
