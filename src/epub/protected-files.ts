// Ported from DeDRM_plugin/ineptepub.py and epubfontdecrypt.py in DeDRM_tools
// Copyright (c) 2009-2022 by i<3cabbages, Apprentice Harper et al.
// Copyright (c) 2021-2023 by noDRM

import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

import type { ArchiveEntry } from "#epub/archive.ts"
import { ENCRYPTION_NAMESPACE } from "#namespaces.ts"
import type { XmlElement } from "#xml.ts"
import { findElement, findElements, getAttribute, parseXml } from "#xml.ts"

const PROTECTIONS = {
  "http://www.w3.org/2001/04/xmlenc#aes128-cbc": "compressed",
  "http://ns.adobe.com/adept/xmlenc#aes128-cbc-uncompressed": "uncompressed",
  "http://www.idpf.org/2008/embedding": "idpf-font",
  "http://ns.adobe.com/pdf/enc#RC": "adobe-font",
} as const

/** How a file is protected. The first two are locked with the book's key, and the others are obfuscated fonts. */
export type Protection = (typeof PROTECTIONS)[keyof typeof PROTECTIONS]

export interface ProtectedFile {
  path: string
  protection: Protection
}

const isKnownAlgorithm = (algorithm: string): algorithm is keyof typeof PROTECTIONS =>
  Object.hasOwn(PROTECTIONS, algorithm)

const readProtectedFile = (encryptedData: XmlElement): Result<ProtectedFile> => {
  const method = findElement(encryptedData, ENCRYPTION_NAMESPACE, "EncryptionMethod")
  const reference = findElement(encryptedData, ENCRYPTION_NAMESPACE, "CipherData", "CipherReference")
  const algorithm = method && getAttribute(method, "Algorithm")
  const path = reference && getAttribute(reference, "URI")
  if (algorithm === undefined || path === undefined)
    return err("an entry in the epub's encryption.xml has no path or no algorithm", undefined)
  if (!isKnownAlgorithm(algorithm))
    return err(`'${path}' is locked with '${algorithm}', which getbook doesn't know`, undefined)
  return { path, protection: PROTECTIONS[algorithm] }
}

/** Reads which files `encryption.xml` lists, and how each one is protected. */
export const readProtectedFiles = (encryptionXml: Buffer): Result<ProtectedFile[]> => {
  const root = parseXml(encryptionXml)
  if (isErr(root)) return err("failed to read the epub's encryption.xml", root)

  const files: ProtectedFile[] = []
  for (const encryptedData of findElements(root, ENCRYPTION_NAMESPACE, "EncryptedData")) {
    const file = readProtectedFile(encryptedData)
    if (isErr(file)) return file
    files.push(file)
  }
  return files
}

/** Finds an entry by a path from inside the book, which can be percent-encoded. */
export const findEntry = (entries: ArchiveEntry[], path: string): ArchiveEntry | undefined => {
  const exactEntry = entries.find((entry) => entry.path === path)
  if (exactEntry) return exactEntry

  const decodedPath = attempt(() => decodeURIComponent(path))
  return isErr(decodedPath) ? undefined : entries.find((entry) => entry.path === decodedPath)
}
