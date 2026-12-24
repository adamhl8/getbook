import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import type { ArchiveEntry } from "#epub/archive.ts"
import { findEntry } from "#epub/protected-files.ts"
import { CONTAINER_NAMESPACE } from "#namespaces.ts"
import type { XmlElement } from "#xml.ts"
import { findElements, getAttribute, parseXml } from "#xml.ts"

export const CONTAINER_PATH = "META-INF/container.xml"

/** The OPF file, which has the book's ID and lists its pages. */
export interface PackageFile {
  path: string
  root: XmlElement
}

const readXmlEntry = (entries: ArchiveEntry[], path: string): Result<XmlElement> => {
  const entry = findEntry(entries, path)
  if (!entry) return err(`the book has no '${path}'`, undefined)
  const root = parseXml(entry.data)
  return isErr(root) ? err(`failed to read '${path}' from the book`, root) : root
}

/** Finds and reads the package file. */
export const readPackageFile = (entries: ArchiveEntry[]): Result<PackageFile> => {
  const container = readXmlEntry(entries, CONTAINER_PATH)
  if (isErr(container)) return container

  const rootfiles = findElements(container, CONTAINER_NAMESPACE, "rootfiles", "rootfile")
  const path = rootfiles.map((rootfile) => getAttribute(rootfile, "full-path")).find((value) => value !== undefined)
  if (path === undefined) return err(`'${CONTAINER_PATH}' doesn't name the book's package file`, undefined)

  const root = readXmlEntry(entries, path)
  return isErr(root) ? root : { path, root }
}
