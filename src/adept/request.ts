import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import type { Warn } from "#http.ts"
import { fetchReply } from "#http.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import type { Vendor } from "#registration.ts"
import type { XmlElement } from "#xml.ts"
import { getAttribute, parseXml } from "#xml.ts"

const REQUEST_TIMEOUT = 60_000

const SCHEME = /^[a-z][\d+\-.a-z]*:\/\//iv
const HTTP_SCHEME = /^https?:\/\//iv

/** Checks an address, and adds `http://` when it has no scheme, because some stores leave it out. */
export const toHttpUrl = (address: string): Result<string> => {
  const url = SCHEME.test(address) ? address : `http://${address}`
  const isValid = HTTP_SCHEME.test(url) && URL.canParse(url)
  return isValid ? url : err(`'${address}' isn't an http or https address`, undefined)
}

/**
 * Sends a request, as a POST when it has a body, and returns the reply's root element. That can be an `error`. With
 * `warn`, which is only for stores, a certificate that isn't valid only causes a warning.
 */
export const sendRequest = async (url: string, body?: string, warn?: Warn): Promise<Result<XmlElement>> => {
  const post = { method: "POST", body, headers: { "Content-Type": "application/vnd.adobe.adept+xml" } }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT)
  const response = await fetchReply(url, body === undefined ? { signal } : { ...post, signal }, warn)
  if (isErr(response)) return err(`failed to reach '${url}'`, response)

  const reply = parseXml(response.bytes)
  if (isErr(reply)) return err(`failed to read the reply from '${url}' (HTTP status ${response.status})`, reply)
  // A web page can be well-formed XML too.
  if (reply.namespace !== ADEPT_NAMESPACE)
    return err(`'${url}' sent '${reply.name}' instead of an ADEPT reply (HTTP status ${response.status})`, undefined)
  return reply
}

/** Returns what an `error` reply says, or `undefined` for any other reply. */
export const getErrorData = (reply: XmlElement): string | undefined =>
  reply.name === "error" && reply.namespace === ADEPT_NAMESPACE ? (getAttribute(reply, "data") ?? "") : undefined

/** Checks that a reply is the expected one. */
export const requireReply = (reply: XmlElement, name: string): Result<XmlElement> => {
  const errorData = getErrorData(reply)
  if (errorData !== undefined) return err(`the server refused: ${errorData}`, undefined)
  if (reply.name !== name) return err(`expected '${name}' from the server, but got '${reply.name}'`, undefined)
  return reply
}

/** Adds the flag that says a request uses ByteBooks' certificates. */
export const addVendorFlag = (url: string, vendor: Vendor): string =>
  vendor === "byteBooks" ? `${url}?ofByteBooks=1` : url
