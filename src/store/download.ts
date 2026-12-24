import type { Buffer } from "node:buffer"

import type { Result } from "ts-explicit-errors"
import { err, isErr } from "ts-explicit-errors"

import type { Warn } from "#http.ts"
import { fetchReply } from "#http.ts"

/** How long a download can go without receiving anything. */
const IDLE_TIMEOUT = 60_000

/** Downloads a book, which is still locked. */
export const downloadBook = async (url: string, warn: Warn): Promise<Result<Buffer>> => {
  const reply = await fetchReply(url, { timeout: IDLE_TIMEOUT }, warn)
  if (isErr(reply)) return err(`failed to download the book from '${url}'`, reply)

  const { status, isOk, bytes } = reply
  return isOk ? bytes : err(`failed to download the book from '${url}' (HTTP status ${status})`, undefined)
}
