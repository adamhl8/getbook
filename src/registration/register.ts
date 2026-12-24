// Ported from calibre-plugin/libadobeAccount.py in the ACSM Input Plugin
// Copyright (c) 2021-2026 Leseratte10

import { Buffer } from "node:buffer"
import { generateKeyPairSync, randomBytes } from "node:crypto"

import { CryptoHasher, XML } from "bun"
import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import { buildClientInfo, buildDocument, buildElement, buildNonce, buildTargetDevice } from "#adept/client.ts"
import { decryptWithLeadingIv, encryptForCertificate, encryptWithLeadingIv } from "#adept/keys.ts"
import { openPkcs12 } from "#adept/pkcs12.ts"
import { addVendorFlag, requireReply, sendRequest, toHttpUrl } from "#adept/request.ts"
import { signDocument } from "#adept/signing.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import type { SavedCredentials, SavedRegistration, Vendor } from "#registration.ts"
import type { XmlElement } from "#xml.ts"
import { findElements, getAttribute, getText, readText } from "#xml.ts"

const DEVICE_TYPE = "standalone"
const DEVICE_KEY_LENGTH = 16

/** An empty username and an empty password. Each is a length byte and then the text. */
const ANONYMOUS_LOGIN = Buffer.from([0, 0])

const requestReply = async (name: string, url: string, body?: string): Promise<Result<XmlElement>> => {
  const reply = await sendRequest(addVendorFlag(url, "byteBooks"), body)
  return isErr(reply) ? reply : requireReply(reply, name)
}

const readUrl = (parent: XmlElement, name: string): Result<string> => {
  const address = readText(parent, ADEPT_NAMESPACE, name)
  return isErr(address) ? address : toHttpUrl(address)
}

/** Reads an element that a reply can have once for ByteBooks and once for Adobe. */
const readVendorText = (parent: XmlElement, name: string, vendor: Vendor): Result<string> => {
  const isByteBooks = vendor === "byteBooks"
  const element = findElements(parent, ADEPT_NAMESPACE, name).find(
    (candidate) => (getAttribute(candidate, "ofByteBooks") === "true") === isByteBooks,
  )
  const text = element ? getText(element).trim() : ""
  return text === "" ? err(`'${name}' is missing for ${vendor}`, undefined) : text
}

const readCredentials = (
  signInReply: XmlElement,
  signInService: XmlElement,
  vendor: Vendor,
): Result<SavedCredentials> => {
  const pkcs12 = readVendorText(signInReply, "pkcs12", vendor)
  if (isErr(pkcs12)) return pkcs12
  const licenseCertificate = readVendorText(signInReply, "licenseCertificate", vendor)
  if (isErr(licenseCertificate)) return licenseCertificate
  const authenticationCertificate = readVendorText(signInService, "certificate", vendor)
  if (isErr(authenticationCertificate)) return authenticationCertificate
  return { pkcs12, licenseCertificate, authenticationCertificate }
}

/** Builds the elements for a new key. Its private half is locked with the device key. */
const buildKeyElements = (name: "Auth" | "License", deviceKey: Buffer): XML.NodeInput[] => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 })
  const encryptedPrivateKey = encryptWithLeadingIv(privateKey.export({ format: "der", type: "pkcs8" }), deviceKey)
  return [
    buildElement(`public${name}Key`, publicKey.export({ format: "der", type: "spki" }).toString("base64")),
    buildElement(`encryptedPrivate${name}Key`, encryptedPrivateKey.toString("base64")),
  ]
}

const buildSignInRequest = (signInCertificate: string, deviceKey: Buffer): Result<string> => {
  const signInData = encryptForCertificate(Buffer.concat([deviceKey, ANONYMOUS_LOGIN]), signInCertificate)
  if (isErr(signInData)) return err("failed to encrypt the sign-in", signInData)

  const document = buildDocument("signIn", { method: "anonymous" }, [
    buildElement("signInData", signInData.toString("base64")),
    ...buildKeyElements("Auth", deviceKey),
    ...buildKeyElements("License", deviceKey),
  ])
  return XML.stringify(document)
}

type Account = Pick<SavedRegistration, "user" | "privateLicenseKey" | "credentials">

/** Creates an anonymous account. */
const signIn = async (authUrl: string, deviceKey: Buffer): Promise<Result<Account>> => {
  const service = await requestReply("authenticationServiceInfo", `${authUrl}/AuthenticationServiceInfo`)
  if (isErr(service)) return service
  const signInCertificate = readVendorText(service, "certificate", "byteBooks")
  if (isErr(signInCertificate)) return signInCertificate
  const request = buildSignInRequest(signInCertificate, deviceKey)
  if (isErr(request)) return request

  const reply = await requestReply("credentials", `${authUrl}/SignInDirect`, request)
  if (isErr(reply)) return reply
  const byteBooks = readCredentials(reply, service, "byteBooks")
  if (isErr(byteBooks)) return byteBooks
  const adobe = readCredentials(reply, service, "adobe")
  // Only older stores need Adobe's, so leave out ones that don't work rather than fail.
  const hasAdobe = !isErr(adobe) && !isErr(openPkcs12(adobe.pkcs12, deviceKey.toString("base64")))
  const user = readText(reply, ADEPT_NAMESPACE, "user")
  if (isErr(user)) return user

  const lockedLicenseKey = readText(reply, ADEPT_NAMESPACE, "encryptedPrivateLicenseKey")
  if (isErr(lockedLicenseKey)) return lockedLicenseKey
  const privateLicenseKey = decryptWithLeadingIv(Buffer.from(lockedLicenseKey, "base64"), deviceKey)
  if (isErr(privateLicenseKey)) return err("failed to decrypt the license key", privateLicenseKey)

  return {
    user,
    privateLicenseKey: privateLicenseKey.toString("base64"),
    credentials: hasAdobe ? { byteBooks, adobe } : { byteBooks },
  }
}

type Device = Pick<SavedRegistration, "device" | "deviceType" | "fingerprint" | "activationUrl">

const readDevice = (token: XmlElement): Result<Device> => {
  const device = readText(token, ADEPT_NAMESPACE, "device")
  if (isErr(device)) return device
  const deviceType = readText(token, ADEPT_NAMESPACE, "deviceType")
  if (isErr(deviceType)) return deviceType
  const fingerprint = readText(token, ADEPT_NAMESPACE, "fingerprint")
  if (isErr(fingerprint)) return fingerprint
  const activationUrl = readUrl(token, "activationURL")
  if (isErr(activationUrl)) return activationUrl
  return { device, deviceType, fingerprint, activationUrl }
}

/** Adds this device to the account. */
const activate = async (serverUrl: string, account: Account, deviceKey: Buffer): Promise<Result<Device>> => {
  const opened = openPkcs12(account.credentials.byteBooks.pkcs12, deviceKey.toString("base64"))
  if (isErr(opened)) return opened

  const serial = new CryptoHasher("sha1").update(randomBytes(256)).digest("hex")
  const fingerprint = new CryptoHasher("sha1").update(serial).update(deviceKey).digest("base64")
  const document = buildDocument("activate", { requestType: "initial" }, [
    buildElement("fingerprint", fingerprint),
    buildElement("deviceType", DEVICE_TYPE),
    ...buildClientInfo(),
    buildTargetDevice({ deviceType: DEVICE_TYPE, fingerprint }),
    ...buildNonce(),
    buildElement("user", account.user),
  ])
  const request = signDocument(document, opened.signingKey)
  if (isErr(request)) return request

  const token = await requestReply("activationToken", `${serverUrl}/Activate`, request)
  return isErr(token) ? token : readDevice(token)
}

/** Registers anonymously. Nothing is saved, so a failure loses nothing. */
export const register = async (serverUrl: string): Promise<Result<SavedRegistration>> => {
  const service = await requestReply("activationServiceInfo", `${serverUrl}/ActivationServiceInfo`)
  if (isErr(service)) return service
  const authUrl = readUrl(service, "authURL")
  if (isErr(authUrl)) return authUrl

  const deviceKey = randomBytes(DEVICE_KEY_LENGTH)
  const account = await signIn(authUrl, deviceKey)
  if (isErr(account)) return err("failed to sign in", account)
  const device = await activate(serverUrl, account, deviceKey)
  if (isErr(device)) return err("failed to activate this device", device)

  return { ...device, ...account, deviceKey: deviceKey.toString("base64") }
}
