import { ADEPT_NAMESPACE } from "#namespaces.ts"
import type { XmlElement } from "#xml.ts"
import { findElement } from "#xml.ts"

/** The elements that say when a loan ends, or how long it lasts. */
const LIMITS = ["until", "duration"]

/** Checks whether a `resourceItemInfo`, from an `.acsm` or from the reply to a claim, is for a book that expires. */
export const isTimeLimited = (item: XmlElement): boolean =>
  LIMITS.some((name) => findElement(item, ADEPT_NAMESPACE, "licenseToken", "permissions", "display", name))
