import { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { setImmediate } from "node:timers/promises"

import forge from "node-forge"
import type { Result } from "ts-explicit-errors"

import type { SavedCredentials, SavedRegistration } from "#registration.ts"

export interface CertifiedKey {
  privateKey: KeyObject
  /** The certificate as base64 DER. */
  certificate: string
  toPkcs12: (deviceKey: string) => string
}

const toBase64 = (asn1: forge.asn1.Asn1) => Buffer.from(forge.asn1.toDer(asn1).getBytes(), "latin1").toString("base64")

/** Makes an RSA key with a self-signed certificate, which can be packed as a PKCS#12. */
export const makeCertifiedKey = (): CertifiedKey => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })
  const forgeKey = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs1", format: "pem" }))

  const certificate = forge.pki.createCertificate()
  certificate.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }))
  const name = [{ name: "commonName", value: "getbook test" }]
  certificate.setSubject(name)
  certificate.setIssuer(name)
  certificate.sign(forgeKey)

  return {
    privateKey,
    certificate: toBase64(forge.pki.certificateToAsn1(certificate)),
    toPkcs12: (deviceKey) =>
      toBase64(forge.pkcs12.toPkcs12Asn1(forgeKey, [certificate], deviceKey, { algorithm: "3des" })),
  }
}

const makeCredentials = (deviceKey: string): SavedCredentials => ({
  pkcs12: makeCertifiedKey().toPkcs12(deviceKey),
  licenseCertificate: makeCertifiedKey().certificate,
  authenticationCertificate: makeCertifiedKey().certificate,
})

/** Stands in for registering with a server, and gives this result. */
export const registerAs = (result: Result<SavedRegistration>) => async (): Promise<Result<SavedRegistration>> => {
  await setImmediate()
  return result
}

/** Makes a registration with new keys that no real server knows. */
export const makeRegistration = (activationUrl = "http://localhost/adept"): SavedRegistration => {
  const deviceKey = randomBytes(16).toString("base64")
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })

  return {
    user: `urn:uuid:${randomUUID()}`,
    device: `urn:uuid:${randomUUID()}`,
    deviceType: "standalone",
    fingerprint: randomBytes(20).toString("base64"),
    activationUrl,
    deviceKey,
    privateLicenseKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    credentials: { byteBooks: makeCredentials(deviceKey), adobe: makeCredentials(deviceKey) },
  }
}
