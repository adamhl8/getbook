import { describe, expect, it } from "bun:test"
import { Buffer } from "node:buffer"
import { constants, createCipheriv, generateKeyPairSync, publicEncrypt, randomBytes } from "node:crypto"

import { CryptoHasher } from "bun"

import { expectMessage, expectValue } from "#__tests__/results.ts"
import { decryptBookKey } from "#adept/book-key.ts"
import { parseXml } from "#xml.ts"

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })

const RESOURCE_ID = "6f300313-d746-44b6-8c88-5b2afa8e0909"
const DEVICE_ID = "51abfbaf-f0e8-474d-b031-626c5224f90f"
const FULFILLMENT_ID = "6ccfbc7a-349b-40ad-82d8-d7a4c717ca13"

const encryptRsa = (data: Buffer) => publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, data)

const toBytes = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex")

/** Adds the layer that a `keyType` over 2 has, as the server does. */
const harden = (data: Buffer, keyType: string) => {
  const [resource, device, fulfillment] = [RESOURCE_ID, DEVICE_ID, FULFILLMENT_ID].map(
    (id) => toBytes(id).readBigUInt64BE() * 2n ** 64n + toBytes(id).readBigUInt64BE(8),
  )
  // oxlint-disable-next-line no-bitwise - the initialization vector is the three IDs XORed together
  const ivNumber = (resource ?? 0n) ^ (device ?? 0n) ^ (fulfillment ?? 0n)
  const iv = Buffer.from(ivNumber.toString(16).padStart(32, "0"), "hex")
  const hash = new CryptoHasher("sha256").update(keyType).digest()
  const remainder = Number(keyType) % 16
  const key = Buffer.concat([hash.subarray(2 * remainder, 16 + remainder), hash.subarray(remainder, 2 * remainder)])
  const cipher = createCipheriv("aes-128-cbc", key, iv)
  return Buffer.concat([cipher.update(data), cipher.final()])
}

const makeLicenseToken = (encryptedKey: string) =>
  expectValue(
    parseXml(`<licenseToken xmlns="http://ns.adobe.com/adept">
      <resource>urn:uuid:${RESOURCE_ID}</resource>
      <device>urn:uuid:${DEVICE_ID}</device>
      <fulfillment>${FULFILLMENT_ID}-00000271</fulfillment>
      ${encryptedKey}
    </licenseToken>`),
  )

describe("decryptBookKey", () => {
  const bookKey = randomBytes(16)
  const locked = encryptRsa(bookKey)

  it("should decrypt a book key without a keyType", () => {
    const token = makeLicenseToken(`<encryptedKey>${locked.toString("base64")}</encryptedKey>`)

    expect(decryptBookKey(token, privateKey)).toStrictEqual(bookKey)
  })

  it.each(["0", "2", "3", "8", "42"])("should decrypt a book key with keyType %s", (keyType) => {
    const data = Number(keyType) > 2 ? harden(locked, keyType) : locked
    const token = makeLicenseToken(`<encryptedKey keyType="${keyType}">${data.toString("base64")}</encryptedKey>`)

    expect(decryptBookKey(token, privateKey)).toStrictEqual(bookKey)
  })

  it("should return nothing for a token without a key", () => {
    expect(decryptBookKey(makeLicenseToken(""), privateKey)).toBeUndefined()
  })

  it("should refuse a key locked for another registration", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 1024 })
    const token = makeLicenseToken(`<encryptedKey>${locked.toString("base64")}</encryptedKey>`)

    expect(expectMessage(decryptBookKey(token, other.privateKey))).toContain("failed to decrypt the book's key")
  })

  it("should refuse a key that isn't 16 bytes", () => {
    const longKey = encryptRsa(randomBytes(24)).toString("base64")
    const token = makeLicenseToken(`<encryptedKey>${longKey}</encryptedKey>`)

    expect(expectMessage(decryptBookKey(token, privateKey))).toContain("24 bytes")
  })

  it("should refuse a keyType that isn't a number", () => {
    const token = makeLicenseToken(`<encryptedKey keyType="new">${locked.toString("base64")}</encryptedKey>`)

    expect(expectMessage(decryptBookKey(token, privateKey))).toContain("'new'")
  })
})
