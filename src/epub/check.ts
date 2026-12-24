import type { Buffer } from "node:buffer"
import path from "node:path"

import type { Result } from "ts-explicit-errors"
import { err, isErr, messageChain } from "ts-explicit-errors"

import type { ArchiveEntry } from "#epub/archive.ts"
import { readArchive } from "#epub/archive.ts"
import type { PackageFile } from "#epub/package-file.ts"
import { CONTAINER_PATH, readPackageFile } from "#epub/package-file.ts"
import { findEntry } from "#epub/protected-files.ts"
import { OPF_NAMESPACE } from "#namespaces.ts"
import { findElements, getAttribute, parseXml } from "#xml.ts"

const FRAGMENT = /#.*$/v

const checkContents = (entries: ArchiveEntry[], expected: ArchiveEntry[]): Result => {
  const length = Math.max(entries.length, expected.length)
  for (let index = 0; index < length; index += 1) {
    const [entry, expectedEntry] = [entries[index], expected[index]]
    const isSame = entry && expectedEntry && entry.path === expectedEntry.path && entry.data.equals(expectedEntry.data)
    if (!isSame) return err(`'${(entry ?? expectedEntry)?.path}' wasn't written correctly`, undefined)
  }
}

/** Checks every page in the reading order. Returns a warning for each one that's missing or can't be read. */
const checkPages = (entries: ArchiveEntry[], packageFile: PackageFile): string[] => {
  const { path: packagePath, root } = packageFile
  const items = findElements(root, OPF_NAMESPACE, "manifest", "item")
  const links = new Map(items.map((item) => [getAttribute(item, "id"), getAttribute(item, "href")]))

  return findElements(root, OPF_NAMESPACE, "spine", "itemref").flatMap((itemref) => {
    const id = getAttribute(itemref, "idref")
    const link = links.get(id)
    if (link === undefined) return [`the reading order has the page '${id}', but the book doesn't list it`]

    const pagePath = path.posix.join(path.posix.dirname(packagePath), link.replace(FRAGMENT, ""))
    const page = findEntry(entries, pagePath)
    if (!page) return [`the page '${pagePath}' is missing from the book`]
    const pageRoot = parseXml(page.data)
    return isErr(pageRoot) ? [`some apps might not show the page '${pagePath}': ${messageChain(pageRoot)}`] : []
  })
}

/**
 * Checks a finished epub. An error means it wasn't written correctly or isn't an epub. Mistakes that the publisher made
 * are only warnings, because nothing in the book is locked anymore.
 */
export const checkEpub = async (bytes: Buffer, expected: ArchiveEntry[]): Promise<Result<string[]>> => {
  const entries = await readArchive(bytes)
  if (isErr(entries)) return entries
  const contentsResult = checkContents(entries, expected)
  if (isErr(contentsResult)) return contentsResult
  if (!findEntry(entries, CONTAINER_PATH)) return err(`it has no '${CONTAINER_PATH}'`, undefined)

  const packageFile = readPackageFile(entries)
  if (isErr(packageFile)) return [`some apps might not open the book: ${messageChain(packageFile)}`]
  return checkPages(entries, packageFile)
}
