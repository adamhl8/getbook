// Ported from calibre-plugin/libadobeFulfill.py and fulfill.py in the ACSM Input Plugin
// Copyright (c) 2021-2026 Leseratte10

import type { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"

import bun from "bun"
import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import { decryptBookKey } from "#adept/book-key.ts"
import { buildDocument, buildElement, buildTargetDevice } from "#adept/client.ts"
import { addVendorFlag, getErrorData, requireReply, sendRequest, toHttpUrl } from "#adept/request.ts"
import { signDocument } from "#adept/signing.ts"
import { isTimeLimited } from "#adept/time-limit.ts"
import type { Warn } from "#http.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import type { Credentials, Registration } from "#registration.ts"
import { introduceToStore } from "#store/introduce.ts"
import type { Voucher } from "#voucher.ts"
import type { XmlElement } from "#xml.ts"
import { findElement, readText } from "#xml.ts"

export interface Claim {
  downloadUrl: string
  /** The key that unlocks the book, or `undefined` when it isn't locked. */
  bookKey: Buffer | undefined
}

export interface ClaimOptions {
  voucher: Voucher
  registration: Registration
  /** Called before the first wait for a store that doesn't know the registration yet. */
  onWait: () => void
  warn: Warn
}

/** Starts every error after the store accepted the claim. */
export const CLAIMED_MESSAGE = "the book is claimed, so it's safe to run this again"
/** Starts the errors after which the store might have accepted the claim. */
const UNCERTAIN_CLAIM_MESSAGE = "failed to claim the book, but it's safe to run this again"
const LOAN_MESSAGE =
  "this book is a library loan, which getbook doesn't handle. It's claimed now, and will expire by itself"

const RETRY_DELAY = 5000
const RETRY_LIMIT = 12

interface KnownRefusal {
  /** What the server's text has in it. */
  code: string
  advice: string
  /** Whether the store can still accept the same claim a little later. */
  isTemporary: boolean
}

/** The refusals that a user can do something about. */
const KNOWN_REFUSALS: KnownRefusal[] = [
  {
    code: "E_ADEPT_REQUEST_EXPIRED",
    advice: "the .acsm has expired, so download a new one from the store",
    isTemporary: false,
  },
  {
    code: "E_LIC_ALREADY_FULFILLED_BY_ANOTHER_USER",
    advice: "the book was already claimed with another registration, so ask the store to reset the download",
    isTemporary: false,
  },
  {
    code: "E_LIC_USER_UNKNOWN",
    advice: "the store doesn't recognize this registration yet, so try again in a few minutes",
    isTemporary: true,
  },
]

const findKnownRefusal = (errorData: string): KnownRefusal | undefined =>
  KNOWN_REFUSALS.find(({ code }) => errorData.includes(code))

const sendClaim = async (options: ClaimOptions, credentials: Credentials): Promise<Result<XmlElement>> => {
  const { voucher, registration, warn } = options
  const { user, device, deviceType } = registration
  const [userElement, deviceElement] = [buildElement("user", user), buildElement("device", device)]
  const document = buildDocument("fulfill", {}, [
    userElement,
    deviceElement,
    buildElement("deviceType", deviceType),
    voucher.document,
    buildTargetDevice(registration, buildElement("activationToken", userElement, deviceElement)),
  ])

  const request = signDocument(document, credentials.signingKey)
  const url = addVendorFlag(`${voucher.storeUrl}/Fulfill`, credentials.vendor)
  return isErr(request) ? request : sendRequest(url, request, warn)
}

const buildRefusalError = (errorData: string, cause: Error | undefined) => {
  const refusal = err(`the store refused the claim: ${errorData}`, cause)
  const advice = findKnownRefusal(errorData)?.advice
  return err("failed to claim the book", advice === undefined ? refusal : err(advice, refusal))
}

/** Sends the claim until the store accepts it, or refuses it for a reason that another try can't fix. */
const sendClaimWithRetries = async (options: ClaimOptions): Promise<Result<XmlElement>> => {
  const { voucher, registration, onWait, warn } = options
  const { byteBooks, adobe } = registration.credentials
  let credentials = byteBooks
  let hasIntroduced = false
  let waitCount = 0

  /* oxlint-disable no-await-in-loop - each try depends on the reply to the one before */
  // oxlint-disable-next-line typescript/no-unnecessary-condition - every way out of the loop returns
  while (true) {
    const reply = await sendClaim(options, credentials)
    if (isErr(reply)) return err(UNCERTAIN_CLAIM_MESSAGE, reply)
    const errorData = getErrorData(reply)
    if (errorData === undefined) return reply
    const knownRefusal = findKnownRefusal(errorData)
    if (knownRefusal?.isTemporary === false) return buildRefusalError(errorData, undefined)

    // Introduce the registration whatever the reason is, because an older store can word this refusal differently.
    if (!hasIntroduced) {
      hasIntroduced = true
      const accepted = await introduceToStore(voucher.storeUrl, registration, warn)
      if (isErr(accepted)) return buildRefusalError(errorData, accepted)
      credentials = accepted
    } else if (errorData.includes("E_ADEPT_INVALID_CERTIFICATE") && credentials.vendor === "byteBooks" && adobe) {
      // A store can accept ByteBooks' certificates for the introduction, and still refuse them for the claim.
      credentials = adobe
    } else if (knownRefusal && waitCount < RETRY_LIMIT) {
      if (waitCount === 0) onWait()
      waitCount += 1
      await bun.sleep(RETRY_DELAY)
    } else return buildRefusalError(errorData, undefined)
  }
  /* oxlint-enable no-await-in-loop - the loop ends here */
}

const readClaim = (envelope: XmlElement, licenseKey: KeyObject): Result<Claim> => {
  const itemPath = ["fulfillmentResult", "resourceItemInfo"]
  const address = readText(envelope, ADEPT_NAMESPACE, ...itemPath, "src")
  if (isErr(address)) return address
  const downloadUrl = toHttpUrl(address)
  if (isErr(downloadUrl)) return downloadUrl

  const licenseToken = findElement(envelope, ADEPT_NAMESPACE, ...itemPath, "licenseToken")
  if (!licenseToken) return err(`'${itemPath.join("/")}/licenseToken' is missing`, undefined)
  const bookKey = decryptBookKey(licenseToken, licenseKey)
  return isErr(bookKey) ? bookKey : { downloadUrl, bookKey }
}

/** Trades an `.acsm` for a download link and the book's key. This ties the book to the registration. */
export const claimBook = async (options: ClaimOptions): Promise<Result<Claim>> => {
  const reply = await sendClaimWithRetries(options)
  if (isErr(reply)) return reply
  const envelope = requireReply(reply, "envelope")
  if (isErr(envelope)) return err(UNCERTAIN_CLAIM_MESSAGE, envelope)

  const item = findElement(envelope, ADEPT_NAMESPACE, "fulfillmentResult", "resourceItemInfo")
  const isReturnable = readText(envelope, ADEPT_NAMESPACE, "fulfillmentResult", "returnable") === "true"
  if (isReturnable || (item && isTimeLimited(item))) return err(LOAN_MESSAGE, undefined)
  const claim = readClaim(envelope, options.registration.licenseKey)
  return isErr(claim) ? err(CLAIMED_MESSAGE, claim) : claim
}
