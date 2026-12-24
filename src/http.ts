import { Buffer } from "node:buffer"

import type { Result } from "ts-explicit-errors"
import { attempt, isErr } from "ts-explicit-errors"

export type Warn = (message: string) => void

export interface HttpRequest extends Omit<BunFetchRequestInit, "headers"> {
  headers?: Record<string, string>
}

export interface HttpReply {
  status: number
  isOk: boolean
  bytes: Buffer
}

/** The headers the real app sends with every request, downloads included. */
const CLIENT_HEADERS = { Accept: "*/*", "User-Agent": "book2png" }

/** Matches OpenSSL's codes for a certificate that isn't valid, like `CERT_HAS_EXPIRED`. */
const CERTIFICATE_ERROR_CODE = /CERT|INVALID_CA|INVALID_PURPOSE|PATH_LENGTH_EXCEEDED|VERIFY/v

const isCertificateError = (error: Error) =>
  "code" in error && typeof error.code === "string" && CERTIFICATE_ERROR_CODE.test(error.code)

/** Fetches a whole reply. With `warn`, a certificate that isn't valid only causes a warning. */
export const fetchReply = async (url: string, request: HttpRequest, warn?: Warn): Promise<Result<HttpReply>> => {
  const headers = { ...CLIENT_HEADERS, ...request.headers }
  const send = async (tls: BunFetchRequestInitTLS) =>
    attempt(async (): Promise<HttpReply> => {
      const reply = await fetch(url, { ...request, headers, tls })
      return { status: reply.status, isOk: reply.ok, bytes: Buffer.from(await reply.arrayBuffer()) }
    })

  const reply = await send({})
  if (!isErr(reply) || !warn || !isCertificateError(reply)) return reply
  warn(`continuing without a secure connection to '${new URL(url).host}': ${reply.message}`)
  return send({ rejectUnauthorized: false })
}
