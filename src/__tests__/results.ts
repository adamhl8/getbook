import type { Result } from "ts-explicit-errors"
import { isErr, messageChain } from "ts-explicit-errors"

/** Returns a result's value, or fails the test with its error. */
export const expectValue = <T>(result: Result<T>): T => {
  if (isErr(result)) throw new Error(`expected a value, but got the error: ${messageChain(result)}`)
  return result
}

/** Returns the full message of a result's error, or fails the test when it has a value. */
export const expectMessage = (result: unknown): string => {
  if (!isErr(result)) throw new Error("expected an error, but got a value")
  return messageChain(result)
}
