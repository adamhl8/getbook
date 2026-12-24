// Ported from calibre-plugin/libadobe.py in the ACSM Input Plugin
// Copyright (c) 2021-2026 Leseratte10

import { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"
import { createPrivateKey } from "node:crypto"

import forge from "node-forge"
import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

export interface OpenedPkcs12 {
  signingKey: KeyObject
  /** The certificate as DER. */
  certificate: Buffer
}

const { certBag: CERTIFICATE_BAG = "", pkcs8ShroudedKeyBag: KEY_BAG = "" } = forge.pki.oids

/** Opens a PKCS#12. Both arguments are base64, and the device key's base64 is the password. */
export const openPkcs12 = (pkcs12: string, deviceKey: string): Result<OpenedPkcs12> => {
  const bags = attempt(() => {
    const opened = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(pkcs12)), deviceKey)
    const getBag = (bagType: string) => opened.getBags({ bagType })[bagType]?.[0]
    return { key: getBag(KEY_BAG)?.key, certificate: getBag(CERTIFICATE_BAG)?.cert }
  })
  if (isErr(bags)) return err("failed to open the PKCS#12", bags)

  const { key, certificate } = bags
  if (!key || !certificate) return err("the PKCS#12 has no RSA key or no certificate", undefined)

  return attempt(() => ({
    signingKey: createPrivateKey(forge.pki.privateKeyToPem(key)),
    certificate: Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes(), "latin1"),
  }))
}
