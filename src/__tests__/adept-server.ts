import { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"
import { constants, createPrivateKey, createPublicKey, publicDecrypt, publicEncrypt, randomUUID } from "node:crypto"
import path from "node:path"

import bun, { XML } from "bun"

import { expectValue } from "#__tests__/results.ts"
import { makeCertifiedKey, makeRegistration } from "#__tests__/test-registration.ts"
import { decryptRsa } from "#adept/keys.ts"
import { openPkcs12 } from "#adept/pkcs12.ts"
import { hashElement } from "#adept/signing.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import type { SavedRegistration, Vendor } from "#registration.ts"
import type { XmlElement } from "#xml.ts"
import { getAttribute, parseXml, readText } from "#xml.ts"

interface ReceivedRequest {
  /** The path's last part, like `Fulfill`. */
  endpoint: string
  vendor: Vendor
  headers: Headers
  body: XmlElement | undefined
}

export interface AdeptServerOptions {
  /** Replies to send first, by endpoint. After those, the endpoint answers normally. */
  replies?: Record<string, string[]>
  /** Whether Adobe's PKCS#12 for a new registration is one that can't be opened. */
  hasBrokenAdobe?: boolean
  /** Whether new registrations also get Adobe's certificates. */
  hasAdobe?: boolean
  /** Whether the store refuses claims until the registration is introduced to it. */
  isNewStore?: boolean
  book?: { bytes: Buffer; bookKey: Buffer | undefined }
  /** Whether the server uses HTTPS with a certificate that has expired. */
  hasExpiredCertificate?: boolean
  isLoan?: boolean
  /** The XML inside `display` in the license, which says how long a loan can be read. */
  displayLimit?: string
  downloadUrl?: string
  /** Called before the book is sent. */
  onDownload?: () => Promise<void>
}

export interface AdeptServer extends Disposable {
  /** The address to register at. */
  activationUrl: string
  storeUrl: string
  requests: ReceivedRequest[]
  /** What each sign-in said, decrypted. */
  signIns: SignIn[]
  /** Makes a registration that this server knows. */
  addRegistration: () => SavedRegistration
}

interface SignIn {
  method: string | undefined
  deviceKey: Buffer
  username: string
  password: string
}

type ServerUrls = Pick<AdeptServer, "activationUrl" | "storeUrl">

const getUrls = ({ origin }: URL): ServerUrls => ({
  activationUrl: `${origin}/adept`,
  storeUrl: `${origin}/fulfillment`,
})

const FIXTURES = path.join(import.meta.dir, "fixtures")

/** Made by `openssl req -x509` for 127.0.0.1, with a key that isn't used anywhere. */
export const EXPIRED_CERTIFICATE = {
  cert: await bun.file(path.join(FIXTURES, "expired.crt.txt")).text(),
  key: await bun.file(path.join(FIXTURES, "expired.key.txt")).text(),
}

const SUCCESS = `<success xmlns="${ADEPT_NAMESPACE}"/>`

export const buildErrorReply = (data: string) =>
  XML.stringify({ name: "error", attributes: { xmlns: ADEPT_NAMESPACE, data } })

const readBody = (request: ReceivedRequest, name: string) => {
  if (!request.body) throw new Error(`${request.endpoint} has no body`)
  return expectValue(readText(request.body, ADEPT_NAMESPACE, name))
}

const isSignedBy = (body: XmlElement, key: KeyObject) => {
  const signature = Buffer.from(expectValue(readText(body, ADEPT_NAMESPACE, "signature")), "base64")
  try {
    return publicDecrypt({ key, padding: constants.RSA_PKCS1_PADDING }, signature).equals(hashElement(body))
  } catch {
    return false
  }
}

const readSignIn = (body: XmlElement, privateKey: KeyObject): SignIn => {
  const encrypted = Buffer.from(expectValue(readText(body, ADEPT_NAMESPACE, "signInData")), "base64")
  const data = expectValue(decryptRsa(encrypted, privateKey))
  const usernameEnd = 17 + (data[16] ?? 0)
  return {
    method: getAttribute(body, "method"),
    deviceKey: data.subarray(0, 16),
    username: data.subarray(17, usernameEnd).toString(),
    password: data.subarray(usernameEnd + 1).toString(),
  }
}

/** Starts a local server that acts as ByteBooks and as a store, and checks the signatures it gets. */
export const startAdeptServer = (options: AdeptServerOptions = {}): AdeptServer => {
  const {
    hasAdobe = true,
    hasBrokenAdobe = false,
    book,
    isLoan = false,
    displayLimit = "",
    downloadUrl,
    onDownload,
  } = options
  const pendingReplies = new Map(Object.entries(options.replies ?? {}).map(([name, replies]) => [name, [...replies]]))
  const requests: ReceivedRequest[] = []
  const signIns: SignIn[] = []
  const signInKey = makeCertifiedKey()
  const signingKeys: Record<Vendor, KeyObject[]> = { byteBooks: [], adobe: [] }
  let licenseKey: KeyObject | undefined
  let isIntroduced = options.isNewStore !== true

  const buildVendorElements = (name: string, byteBooks: string, adobe: string) =>
    `<${name} ofByteBooks="true">${byteBooks}</${name}>${hasAdobe ? `<${name}>${adobe}</${name}>` : ""}`

  const signIn = (request: ReceivedRequest) => {
    if (!request.body) throw new Error("the sign-in has no body")
    const received = readSignIn(request.body, signInKey.privateKey)
    signIns.push(received)

    const deviceKey = received.deviceKey.toString("base64")
    const [byteBooks, adobe] = [makeCertifiedKey(), makeCertifiedKey()]
    signingKeys.byteBooks.push(createPublicKey(byteBooks.privateKey))
    signingKeys.adobe.push(createPublicKey(adobe.privateKey))
    return `<credentials xmlns="${ADEPT_NAMESPACE}">
      <user>urn:uuid:${randomUUID()}</user>
      <username method="anonymous"></username>
      ${buildVendorElements("pkcs12", byteBooks.toPkcs12(deviceKey), hasBrokenAdobe ? "AAAA" : adobe.toPkcs12(deviceKey))}
      <encryptedPrivateLicenseKey>${readBody(request, "encryptedPrivateLicenseKey")}</encryptedPrivateLicenseKey>
      ${buildVendorElements("licenseCertificate", makeCertifiedKey().certificate, makeCertifiedKey().certificate)}
    </credentials>`
  }

  const activate = (request: ReceivedRequest, urls: ServerUrls) => `<activationToken xmlns="${ADEPT_NAMESPACE}">
      <device>urn:uuid:${randomUUID()}</device>
      <fingerprint>${readBody(request, "fingerprint")}</fingerprint>
      <deviceType>${readBody(request, "deviceType")}</deviceType>
      <activationURL>${urls.activationUrl}</activationURL>
      <user>${readBody(request, "user")}</user>
      <signature>AAAA</signature>
    </activationToken>`

  const lockBookKey = () => {
    if (!book?.bookKey) return ""
    if (!licenseKey) throw new Error("no registration was added")
    const locked = publicEncrypt({ key: licenseKey, padding: constants.RSA_PKCS1_PADDING }, book.bookKey)
    return `<encryptedKey keyInfo="user">${locked.toString("base64")}</encryptedKey>`
  }

  const fulfill = (request: ReceivedRequest, urls: ServerUrls) => `<envelope xmlns="${ADEPT_NAMESPACE}">
      <fulfillmentResult>
        <fulfillment>${randomUUID()}-00000001</fulfillment>
        <returnable>${isLoan}</returnable>
        <initial>true</initial>
        <resourceItemInfo>
          <resource>urn:uuid:${randomUUID()}</resource>
          <src>${downloadUrl ?? `${urls.storeUrl}/book.epub`}</src>
          <downloadType>simple</downloadType>
          <licenseToken>
            <user>${readBody(request, "user")}</user>
            ${lockBookKey()}
            <permissions><display>${displayLimit}</display></permissions>
          </licenseToken>
        </resourceItemInfo>
      </fulfillmentResult>
    </envelope>`

  const handlers: Record<string, (request: ReceivedRequest, urls: ServerUrls) => string> = {
    ActivationServiceInfo: (_, { activationUrl }) => `<activationServiceInfo xmlns="${ADEPT_NAMESPACE}">
        <authURL>${activationUrl}</authURL>
        <userInfoURL>${activationUrl}</userInfoURL>
        ${buildVendorElements("certificate", makeCertifiedKey().certificate, makeCertifiedKey().certificate)}
      </activationServiceInfo>`,
    AuthenticationServiceInfo: () => `<authenticationServiceInfo xmlns="${ADEPT_NAMESPACE}">
        ${buildVendorElements("certificate", signInKey.certificate, makeCertifiedKey().certificate)}
      </authenticationServiceInfo>`,
    SignInDirect: signIn,
    Activate: activate,
    Auth: () => {
      isIntroduced = true
      return SUCCESS
    },
    InitLicenseService: () => SUCCESS,
    Fulfill: (request, urls) =>
      isIntroduced ? fulfill(request, urls) : buildErrorReply("E_ADEPT_DISTRIBUTOR_AUTH http://store.example"),
  }
  const signedEndpoints = new Set(["Activate", "InitLicenseService", "Fulfill"])

  const reply = (request: ReceivedRequest, urls: ServerUrls): string => {
    const { endpoint, vendor, body } = request
    if (signedEndpoints.has(endpoint) && !(body && signingKeys[vendor].some((key) => isSignedBy(body, key))))
      return buildErrorReply("E_TEST_BAD_SIGNATURE")

    const pendingReply = pendingReplies.get(endpoint)?.shift()
    return pendingReply ?? handlers[endpoint]?.(request, urls) ?? buildErrorReply("E_TEST_UNKNOWN_ENDPOINT")
  }

  const server = bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    ...(options.hasExpiredCertificate === true && { tls: EXPIRED_CERTIFICATE }),
    fetch: async (request, { url }) => {
      const { pathname, searchParams } = new URL(request.url)
      const endpoint = pathname.split("/").at(-1) ?? ""
      const text = await request.text()
      const vendor = searchParams.get("ofByteBooks") === "1" ? "byteBooks" : "adobe"
      const body = text === "" ? undefined : expectValue(parseXml(text))
      const received: ReceivedRequest = { endpoint, vendor, headers: request.headers, body }
      requests.push(received)

      if (endpoint === "book.epub") {
        await onDownload?.()
        return new Response(book?.bytes)
      }
      return new Response(reply(received, getUrls(url)))
    },
  })

  return {
    ...getUrls(server.url),
    requests,
    signIns,
    addRegistration: () => {
      const registration = makeRegistration(getUrls(server.url).activationUrl)
      const { credentials, deviceKey, privateLicenseKey } = registration
      for (const vendor of ["byteBooks", "adobe"] as const) {
        const opened = openPkcs12(credentials[vendor]?.pkcs12 ?? "", deviceKey)
        signingKeys[vendor].push(createPublicKey(expectValue(opened).signingKey))
      }
      const privateKey = Buffer.from(privateLicenseKey, "base64")
      licenseKey = createPublicKey(createPrivateKey({ key: privateKey, format: "der", type: "pkcs8" }))
      return registration
    },
    [Symbol.dispose]: () => {
      void server.stop(true)
    },
  }
}
