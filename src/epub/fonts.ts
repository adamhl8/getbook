// Ported from DeDRM_plugin/epubfontdecrypt.py in DeDRM_tools
// Copyright (c) 2021-2023 by noDRM

import { Buffer } from "node:buffer"
import { inflateRawSync } from "node:zlib"

import { CryptoHasher } from "bun"
import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

import { xorBytes } from "#adept/keys.ts"
import type { PackageFile } from "#epub/package-file.ts"
import type { Protection } from "#epub/protected-files.ts"
import { DC_NAMESPACE, OPF_NAMESPACE } from "#namespaces.ts"
import { findElements, getText } from "#xml.ts"

export type FontProtection = Extract<Protection, "idpf-font" | "adobe-font">

interface FontRules {
  /** Makes the key from one of the book's IDs, without whitespace. Returns `undefined` for an ID that can't be one. */
  toKey: (id: string) => Buffer | undefined
  /** How many bytes at the start of a font are obfuscated. */
  obfuscatedLength: number
}

const WHITESPACE = /[\t\n\r ]/gv
const UUID_PREFIX = "urn:uuid:"
const ADOBE_ID = /^[\da-f]{16,}$/iv
const ADOBE_KEY_DIGITS = 32

/** The first bytes of OpenType, TrueType, font collection, WOFF, and WOFF2 files. */
const FONT_SIGNATURES = new Set(["OTTO", "\0\u{1}\0\0", "true", "ttcf", "wOFF", "wOF2"])

const toAdobeKey = (id: string) => {
  const digits = id.replace(UUID_PREFIX, "").replaceAll("-", "")
  return ADOBE_ID.test(digits) ? Buffer.from((digits + digits).slice(0, ADOBE_KEY_DIGITS), "hex") : undefined
}

const FONT_RULES: Record<FontProtection, FontRules> = {
  "idpf-font": {
    toKey: (id) => Buffer.from(new CryptoHasher("sha1").update(id).digest()),
    obfuscatedLength: 1040,
  },
  "adobe-font": { toKey: toAdobeKey, obfuscatedLength: 1024 },
}

/** Reads all of the book's IDs, without whitespace. */
export const readIds = ({ root }: PackageFile): string[] =>
  findElements(root, OPF_NAMESPACE, "metadata")
    .flatMap((metadata) => findElements(metadata, DC_NAMESPACE, "identifier"))
    .map((identifier) => getText(identifier).replaceAll(WHITESPACE, ""))
    .filter((id) => id !== "")

const isFont = (data: Buffer) => FONT_SIGNATURES.has(data.toString("latin1", 0, 4))

/**
 * Restores an obfuscated font. Its key is one of the book's IDs. Books don't always name the right one, so this tries
 * all of them.
 */
export const restoreFont = (data: Buffer, protection: FontProtection, ids: string[]): Result<Buffer> => {
  const { toKey, obfuscatedLength } = FONT_RULES[protection]
  // Some books compress a font before obfuscating it, others after, and others not at all.
  const inflated = attempt(() => inflateRawSync(data))
  // Some books list a font that was never obfuscated, so start with the data as it is.
  const candidates: Result<Buffer>[] = [data, inflated]

  for (const id of ids) {
    const key = toKey(id)
    if (!key) continue
    const deobfuscate = (bytes: Buffer) =>
      Buffer.concat([xorBytes(bytes.subarray(0, obfuscatedLength), key), bytes.subarray(obfuscatedLength)])
    const restored = deobfuscate(data)
    candidates.push(
      restored,
      attempt(() => inflateRawSync(restored)),
      isErr(inflated) ? inflated : deobfuscate(inflated),
    )
  }

  // Check each one, because obfuscated data can inflate by chance.
  const font = candidates.find((candidate) => !isErr(candidate) && isFont(candidate))
  return font ?? err("none of the book's IDs is the font's key", undefined)
}
