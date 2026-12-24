import { Buffer } from "node:buffer"

import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import type { ArchiveEntry } from "#epub/archive.ts"
import { MIMETYPE_PATH, readArchive, writeArchive } from "#epub/archive.ts"
import { checkEpub } from "#epub/check.ts"
import type { LockProtection } from "#epub/decrypt.ts"
import { decryptEntry, isLockedFile } from "#epub/decrypt.ts"
import type { FontProtection } from "#epub/fonts.ts"
import { readIds, restoreFont } from "#epub/fonts.ts"
import { readPackageFile } from "#epub/package-file.ts"
import type { ProtectedFile, Protection } from "#epub/protected-files.ts"
import { findEntry, readProtectedFiles } from "#epub/protected-files.ts"

export interface UnlockedEpub {
  bytes: Buffer
  /** What's wrong with the book that doesn't keep it from being read. */
  warnings: string[]
}

const MIMETYPE = Buffer.from("application/epub+zip")
const ENCRYPTION_PATH = "META-INF/encryption.xml"

/** The files that describe the DRM, which mean nothing once it's gone. */
const DRM_PATHS = new Set([ENCRYPTION_PATH, "META-INF/rights.xml"])

const isLock = (protection: Protection): protection is LockProtection =>
  protection === "compressed" || protection === "uncompressed"

/** A listed file together with its entry in the zip. */
interface ProtectedEntry {
  entry: ArchiveEntry
  protection: Protection
}

interface MatchedFiles {
  found: ProtectedEntry[]
  missing: ProtectedFile[]
}

const matchFiles = (files: ProtectedFile[], entries: ArchiveEntry[]): MatchedFiles => {
  const found: ProtectedEntry[] = []
  const missing: ProtectedFile[] = []
  for (const file of files) {
    const { path, protection } = file
    const entry = findEntry(entries, path)
    if (!entry) missing.push(file)
    // A file can be listed twice, and undoing the same protection twice would break it.
    else if (!found.some((other) => other.entry === entry && other.protection === protection))
      found.push({ entry, protection })
  }
  return { found, missing }
}

/** Checks that no file is still locked without being listed under its own name. Returns warnings about missing files. */
const checkUnmatchedFiles = (
  matched: MatchedFiles,
  entries: ArchiveEntry[],
  bookKey: Buffer | undefined,
): Result<string[]> => {
  const { found, missing } = matched
  const foundEntries = new Set(found.map(({ entry }) => entry))
  const stillLocked = entries.find((entry) => !foundEntries.has(entry) && isLockedFile(entry, bookKey))
  if (stillLocked) return err(`'${stillLocked.path}' is still locked, because the book doesn't list it`, undefined)

  // Without the key, or when it wasn't compressed, a file under another name might not be recognized as locked.
  const unrecognizable = missing.find(({ protection }) => protection !== "compressed" || !bookKey)
  if (unrecognizable) return err(`'${unrecognizable.path}' is missing, or still locked under another name`, undefined)
  return missing.map(({ path }) => `the book lists '${path}', but doesn't have it`)
}

/** Replaces the contents of some entries, given by their paths. */
const replaceContents = (entries: ArchiveEntry[], contents: Map<string, Buffer>): ArchiveEntry[] =>
  entries.map(({ path, data, modified }) => ({ path, data: contents.get(path) ?? data, modified }))

/** Decrypts every locked entry. */
const decryptEntries = (
  entries: ArchiveEntry[],
  found: ProtectedEntry[],
  bookKey: Buffer | undefined,
): Result<ArchiveEntry[]> => {
  const contents = new Map<string, Buffer>()
  for (const { entry, protection } of found) {
    if (!isLock(protection)) continue
    if (!bookKey) return err("the book is locked, but the store didn't send its key", undefined)

    const decrypted = decryptEntry(entry.data, bookKey, protection)
    if (isErr(decrypted)) return err(`failed to unlock '${entry.path}'`, decrypted)
    contents.set(entry.path, decrypted)
  }
  return replaceContents(entries, contents)
}

/** Restores every obfuscated font. This has to run on decrypted entries, because a font can be encrypted too. */
const restoreFonts = (entries: ArchiveEntry[], found: ProtectedEntry[]): Result<ArchiveEntry[]> => {
  const protections = new Map<string, FontProtection>()
  for (const { entry, protection } of found) if (!isLock(protection)) protections.set(entry.path, protection)
  if (protections.size === 0) return entries

  const packageFile = readPackageFile(entries)
  // A font that isn't obfuscated after all doesn't need an ID.
  const ids = isErr(packageFile) ? [] : readIds(packageFile)

  const contents = new Map<string, Buffer>()
  for (const { path, data } of entries) {
    const protection = protections.get(path)
    if (!protection) continue
    const font = restoreFont(data, protection, ids)
    if (isErr(font)) return err(`failed to restore the font '${path}'`, isErr(packageFile) ? packageFile : font)
    contents.set(path, font)
  }
  return replaceContents(entries, contents)
}

const findMimetype = (entries: ArchiveEntry[]) => entries.find(({ path }) => path === MIMETYPE_PATH)

/** Puts the standard `mimetype` first, and leaves out what described the DRM. */
const tidyEntries = (entries: ArchiveEntry[]): ArchiveEntry[] => {
  const modified = findMimetype(entries)?.modified ?? new Date()
  const mimetype = { path: MIMETYPE_PATH, data: MIMETYPE, modified }
  return [mimetype, ...entries.filter(({ path }) => path !== MIMETYPE_PATH && !DRM_PATHS.has(path))]
}

/** Checks the finished bytes, and adds the warnings from that to the ones so far. */
const finishEpub = async (
  bytes: Buffer,
  entries: ArchiveEntry[],
  warnings: string[],
): Promise<Result<UnlockedEpub>> => {
  const checkWarnings = await checkEpub(bytes, entries)
  if (isErr(checkWarnings)) return err("the finished epub isn't usable", checkWarnings)
  return { bytes, warnings: [...warnings, ...checkWarnings] }
}

/** Removes the DRM from a downloaded book. Any part that can't be unlocked is an error. */
export const unlockEpub = async (download: Buffer, bookKey: Buffer | undefined): Promise<Result<UnlockedEpub>> => {
  const entries = await readArchive(download)
  if (isErr(entries)) return entries

  const encryptionEntry = entries.find(({ path }) => path === ENCRYPTION_PATH)
  const protectedFiles = encryptionEntry ? readProtectedFiles(encryptionEntry.data) : []
  if (isErr(protectedFiles)) return protectedFiles
  const matched = matchFiles(protectedFiles, entries)
  const decryptedEntries = decryptEntries(entries, matched.found, bookKey)
  if (isErr(decryptedEntries)) return decryptedEntries
  const warnings = checkUnmatchedFiles(matched, entries, bookKey)
  if (isErr(warnings)) return warnings
  const isMimetypeRight = findMimetype(entries)?.data.equals(MIMETYPE)
  if (protectedFiles.length === 0 && isMimetypeRight === true) return finishEpub(download, entries, warnings)
  const unlockedEntries = restoreFonts(decryptedEntries, matched.found)
  if (isErr(unlockedEntries)) return unlockedEntries

  const finalEntries = tidyEntries(unlockedEntries)
  const bytes = await writeArchive(finalEntries)
  return isErr(bytes) ? bytes : finishEpub(bytes, finalEntries, warnings)
}
