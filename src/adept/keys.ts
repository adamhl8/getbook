import { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"
import {
  constants,
  createCipheriv,
  createDecipheriv,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  X509Certificate,
} from "node:crypto"

import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

const AES = "aes-128-cbc"
const AES_BLOCK_SIZE = 16

/** PKCS#1 v1.5 needs at least 8 bytes of padding, after the two that start the block. */
const RSA_SHORTEST_PADDING_END = 10

/** Decrypts with AES-128-CBC, and leaves the padding on. */
export const decryptAesCbc = (data: Buffer, key: Buffer, iv: Buffer): Result<Buffer> =>
  attempt(() => {
    const decipher = createDecipheriv(AES, key, iv).setAutoPadding(false)
    return Buffer.concat([decipher.update(data), decipher.final()])
  })

/** Removes AES padding. Only its last byte counts, because the other ones can hold anything. */
export const removeAesPadding = (data: Buffer): Result<Buffer> => {
  const paddingLength = data.at(-1) ?? 0
  if (paddingLength < 1 || paddingLength > AES_BLOCK_SIZE) return err("the padding isn't valid", undefined)
  return data.subarray(0, -paddingLength)
}

/** Decrypts data that starts with its initialization vector, and removes its padding. */
export const decryptWithLeadingIv = (data: Buffer, key: Buffer): Result<Buffer> => {
  const padded = decryptAesCbc(data.subarray(AES_BLOCK_SIZE), key, data.subarray(0, AES_BLOCK_SIZE))
  return isErr(padded) ? padded : removeAesPadding(padded)
}

/** Encrypts data, and puts its random initialization vector first. */
export const encryptWithLeadingIv = (data: Buffer, key: Buffer): Buffer => {
  const iv = randomBytes(AES_BLOCK_SIZE)
  const cipher = createCipheriv(AES, key, iv)
  return Buffer.concat([iv, cipher.update(data), cipher.final()])
}

/** Encrypts with the RSA key of a certificate, given as base64. */
export const encryptForCertificate = (data: Buffer, certificate: string): Result<Buffer> =>
  attempt(() => {
    const { publicKey } = new X509Certificate(Buffer.from(certificate, "base64"))
    return publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, data)
  })

/** Decrypts RSA with PKCS#1 v1.5 padding. */
export const decryptRsa = (data: Buffer, key: KeyObject): Result<Buffer> => {
  // Remove the padding by hand, because Bun refuses to do it in `privateDecrypt`.
  const block = attempt(() => privateDecrypt({ key, padding: constants.RSA_NO_PADDING }, data))
  if (isErr(block)) return block

  const paddingEnd = block.indexOf(0, 2)
  const isPadded = block[0] === 0 && block[1] === 2 && paddingEnd >= RSA_SHORTEST_PADDING_END
  return isPadded ? block.subarray(paddingEnd + 1) : err("it was locked with another key", undefined)
}

/** XORs data with a key, which repeats when it's shorter. */
export const xorBytes = (data: Buffer, key: Buffer): Buffer =>
  // oxlint-disable-next-line no-bitwise - XOR has no other operator
  Buffer.from(data.map((byte, index) => byte ^ (key[index % key.length] ?? 0)))
