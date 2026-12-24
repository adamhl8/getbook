// Ported from DeDRM_plugin/ineptepub.py in DeDRM_tools
// Copyright (c) 2009-2022 by i<3cabbages, Apprentice Harper et al.

import type { Buffer } from "node:buffer"
import { inflateRawSync } from "node:zlib"

import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

import { decryptWithLeadingIv } from "#adept/keys.ts"
import type { ArchiveEntry } from "#epub/archive.ts"
import type { Protection } from "#epub/protected-files.ts"

export type LockProtection = Extract<Protection, "compressed" | "uncompressed">

const BLOCK_SIZE = 16

/** The initialization vector and one block of data. */
const SHORTEST_LENGTH = 2 * BLOCK_SIZE

/** Matches the names of XML and HTML files, but not of the `._` files that macOS adds to a zip, which are binary. */
const MARKUP_PATH = /(?:^|\/)(?!\._)[^\/]*\.(?:html?|ncx|opf|svg|xht|xhtml|xml)$/iv
/** Matches the start of XML or HTML. Some files have one or two byte order marks first, of up to three bytes each. */
const MARKUP_START = /^\P{ASCII}{0,6}\s*<(?:[!?]|[a-z][\w\-.:]*[\s\/>])/iv

const hasLockedLength = (data: Buffer) => data.length >= SHORTEST_LENGTH && data.length % BLOCK_SIZE === 0

// Leave out the zero bytes, so that this also recognizes UTF-16.
const isMarkup = (data: Buffer) => MARKUP_START.test(data.toString("latin1").replaceAll("\0", ""))

/** Unlocks one file with the book's key. It fails unless the result is what the protection says it should be. */
export const decryptEntry = (data: Buffer, bookKey: Buffer, protection: LockProtection): Result<Buffer> => {
  if (!hasLockedLength(data)) return err("its length isn't one that a locked file can have", undefined)

  const decrypted = decryptWithLeadingIv(data, bookKey)
  if (isErr(decrypted) || protection === "uncompressed") return decrypted
  return attempt(() => inflateRawSync(decrypted))
}

/**
 * Checks whether an unlisted file is locked. XML and HTML can be recognized without the key. Any other file can only be
 * recognized with the key, and when it was compressed.
 */
export const isLockedFile = ({ path, data }: ArchiveEntry, bookKey: Buffer | undefined): boolean => {
  if (MARKUP_PATH.test(path) && hasLockedLength(data) && !isMarkup(data)) return true
  if (!bookKey || isErr(decryptEntry(data, bookKey, "compressed"))) return false
  // Some random data inflates too, but then its end isn't part of what was compressed.
  const withoutLastByte = decryptWithLeadingIv(data, bookKey)
  return !isErr(withoutLastByte) && isErr(attempt(() => inflateRawSync(withoutLastByte.subarray(0, -1))))
}
