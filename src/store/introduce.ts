// Ported from calibre-plugin/libadobeFulfill.py in the ACSM Input Plugin
// Copyright (c) 2021-2026 Leseratte10

import { XML } from "bun"
import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import { buildDocument, buildElement, buildNonce } from "#adept/client.ts"
import { addVendorFlag, getErrorData, requireReply, sendRequest } from "#adept/request.ts"
import { signDocument } from "#adept/signing.ts"
import type { Warn } from "#http.ts"
import type { Credentials, Registration } from "#registration.ts"
import type { XmlElement } from "#xml.ts"

const buildAuthRequest = (user: string, credentials: Credentials): string => {
  const { certificate, licenseCertificate, authenticationCertificate } = credentials
  const document = buildDocument("credentials", {}, [
    buildElement("user", user),
    buildElement("certificate", certificate),
    buildElement("licenseCertificate", licenseCertificate),
    buildElement("authenticationCertificate", authenticationCertificate),
  ])
  return XML.stringify(document)
}

/** Tells the license server that this registration uses the store. */
const initLicenseService = async (
  storeUrl: string,
  registration: Registration,
  credentials: Credentials,
): Promise<Result<XmlElement>> => {
  const { user, activationUrl } = registration
  const { vendor, signingKey } = credentials
  const document = buildDocument("licenseServiceRequest", { identity: "user" }, [
    buildElement("operatorURL", storeUrl),
    ...buildNonce(),
    buildElement("user", user),
  ])
  const request = signDocument(document, signingKey)
  return isErr(request) ? request : sendRequest(addVendorFlag(`${activationUrl}/InitLicenseService`, vendor), request)
}

/**
 * Introduces the registration to a store, which has to happen before the first claim there. Returns the credentials the
 * store accepted, because the claim has to use the same ones.
 */
export const introduceToStore = async (
  storeUrl: string,
  registration: Registration,
  warn: Warn,
): Promise<Result<Credentials>> => {
  const { byteBooks, adobe } = registration.credentials
  const sendAuth = async (credentials: Credentials) => {
    const request = buildAuthRequest(registration.user, credentials)
    return sendRequest(addVendorFlag(`${storeUrl}/Auth`, credentials.vendor), request, warn)
  }

  let accepted = byteBooks
  let sentAuth = await sendAuth(accepted)
  const isOlderStore = !isErr(sentAuth) && getErrorData(sentAuth)?.includes("E_ADEPT_INVALID_CERTIFICATE")
  if (isOlderStore === true && adobe) {
    accepted = adobe
    sentAuth = await sendAuth(accepted)
  }
  const authReply = isErr(sentAuth) ? sentAuth : requireReply(sentAuth, "success")
  if (isErr(authReply)) return err("failed to introduce the registration to the store", authReply)

  const sentInit = await initLicenseService(storeUrl, registration, accepted)
  const initReply = isErr(sentInit) ? sentInit : requireReply(sentInit, "success")
  if (isErr(initReply)) return err("failed to introduce the registration to the license server", initReply)
  return accepted
}
