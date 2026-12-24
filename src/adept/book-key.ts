// Ported from DeDRM_plugin/ineptepub.py in DeDRM_tools
// Copyright (c) 2009-2022 by i<3cabbages, Apprentice Harper et al.

import { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"

import { CryptoHasher } from "bun"
import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import { decryptAesCbc, decryptRsa, removeAesPadding, xorBytes } from "#adept/keys.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import type { XmlElement } from "#xml.ts"
import { findElement, getAttribute, getText, readText } from "#xml.ts"

const BOOK_KEY_LENGTH = 16

/** A `keyType` over this one has an extra layer around the locked key. */
const LAST_PLAIN_KEY_TYPE = 2

const DIGITS = /^\d+$/v
const UUID = /^(?:urn:uuid:)?(?<uuid>[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})/iv

const readUuid = (licenseToken: XmlElement, name: string): Result<Buffer> => {
  const text = readText(licenseToken, ADEPT_NAMESPACE, name)
  if (isErr(text)) return text
  const uuid = UUID.exec(text)?.groups?.["uuid"]
  if (uuid === undefined) return err(`'${name}' isn't a UUID`, undefined)
  return Buffer.from(uuid.replaceAll("-", ""), "hex")
}

/** Removes the extra layer around the locked key. Its key and vector come from `keyType` and the token's IDs. */
const removeHardening = (licenseToken: XmlElement, keyType: string, data: Buffer): Result<Buffer> => {
  const resource = readUuid(licenseToken, "resource")
  if (isErr(resource)) return resource
  const device = readUuid(licenseToken, "device")
  if (isErr(device)) return device
  const fulfillment = readUuid(licenseToken, "fulfillment")
  if (isErr(fulfillment)) return fulfillment
  const iv = xorBytes(xorBytes(resource, device), fulfillment)

  const hash = Buffer.from(new CryptoHasher("sha256").update(keyType).digest())
  const remainder = Number(keyType) % 16
  const key = Buffer.concat([hash.subarray(2 * remainder, 16 + remainder), hash.subarray(remainder, 2 * remainder)])

  const padded = decryptAesCbc(data, key, iv)
  return isErr(padded) ? padded : removeAesPadding(padded)
}

/** Gets the book's key from a `licenseToken`, or `undefined` when the book has none. */
export const decryptBookKey = (licenseToken: XmlElement, licenseKey: KeyObject): Result<Buffer | undefined> => {
  const encryptedKey = findElement(licenseToken, ADEPT_NAMESPACE, "encryptedKey")
  if (!encryptedKey) return undefined

  const keyType = getAttribute(encryptedKey, "keyType") ?? "0"
  if (!DIGITS.test(keyType)) return err(`the book's key has the unknown type '${keyType}'`, undefined)

  const data = Buffer.from(getText(encryptedKey), "base64")
  const isHardened = Number(keyType) > LAST_PLAIN_KEY_TYPE
  const lockedKey = isHardened ? removeHardening(licenseToken, keyType, data) : data
  if (isErr(lockedKey)) return err("failed to remove the extra layer from the book's key", lockedKey)

  const bookKey = decryptRsa(lockedKey, licenseKey)
  if (isErr(bookKey)) return err("failed to decrypt the book's key", bookKey)
  if (bookKey.length !== BOOK_KEY_LENGTH)
    return err(`the book's key has ${bookKey.length} bytes instead of ${BOOK_KEY_LENGTH}`, undefined)
  return bookKey
}
