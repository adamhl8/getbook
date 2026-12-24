import { describe, expect, it } from "bun:test"
import { createPublicKey, X509Certificate } from "node:crypto"
import path from "node:path"

import bun from "bun"

import { expectMessage, expectValue } from "#__tests__/results.ts"
import { openPkcs12 } from "#adept/pkcs12.ts"

/** Made by `openssl pkcs12 -export -legacy` with a key that isn't used anywhere. */
const PKCS12 = await bun.file(path.join(import.meta.dir, "fixtures/made-up.p12.txt")).text()
const DEVICE_KEY = "Z2V0Ym9vay10ZXN0LWtleQ=="

describe("openPkcs12", () => {
  it("should open a PKCS#12 with the old RC2 and 3DES encryption", () => {
    const { signingKey, certificate } = expectValue(openPkcs12(PKCS12, DEVICE_KEY))

    const certificateKey = new X509Certificate(certificate).publicKey
    const publicKey = createPublicKey(signingKey)

    expect(publicKey.equals(certificateKey)).toBe(true)
  })

  it("should refuse the wrong device key", () => {
    const opened = openPkcs12(PKCS12, "AAAAAAAAAAAAAAAAAAAAAA==")

    expect(expectMessage(opened)).toContain("failed to open the PKCS#12")
  })

  it("should refuse something that isn't a PKCS#12", () => {
    const opened = openPkcs12("AAAA", DEVICE_KEY)

    expect(expectMessage(opened)).toContain("failed to open the PKCS#12")
  })
})
