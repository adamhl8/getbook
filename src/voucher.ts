import { Buffer } from "node:buffer"

import type { XML } from "bun"
import bun from "bun"
import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

import { toHttpUrl } from "#adept/request.ts"
import { isTimeLimited } from "#adept/time-limit.ts"
import { ADEPT_NAMESPACE, DC_NAMESPACE } from "#namespaces.ts"
import type { XmlElement } from "#xml.ts"
import { findElement, getText, parseXmlNode, readText, resolveNamespaces } from "#xml.ts"

/** The contents of an `.acsm`, which a store trades for a book. */
export interface Voucher {
  title: string | undefined
  storeUrl: string
  /** The whole `.acsm`, which goes into the claim. */
  document: XML.Node
}

interface ParsedToken {
  document: XML.Node
  root: XmlElement
}

const parseToken = (content: Buffer): Result<ParsedToken> => {
  // The plugin's signing refuses entities from a DOCTYPE, and `XML.parse` expands them without saying so.
  // Leave out the zero bytes, so that this also finds one in UTF-16.
  const text = content.toString("latin1").replaceAll("\0", "")
  if (text.includes("<!DOCTYPE")) return err("it has a DOCTYPE, which an .acsm never needs", undefined)

  const document = parseXmlNode(content)
  if (isErr(document)) return document
  const root = resolveNamespaces(document)
  if (isErr(root)) return root
  const isToken = root.name === "fulfillmentToken" && root.namespace === ADEPT_NAMESPACE
  return isToken ? { document, root } : err(`it has '${root.name}' instead of 'fulfillmentToken'`, undefined)
}

/** Reads an `.acsm`, and refuses one that getbook can't handle. */
export const readVoucher = async (file: string): Promise<Result<Voucher>> => {
  const content = await attempt(async () => Buffer.from(await bun.file(file).bytes()))
  if (isErr(content)) return err(`failed to read '${file}'`, content)
  const token = parseToken(content)
  if (isErr(token)) return err(`'${file}' isn't an .acsm from a store, so download it again`, token)
  const { document, root } = token

  const item = findElement(root, ADEPT_NAMESPACE, "resourceItemInfo")
  if (item && isTimeLimited(item))
    return err("this book is a library loan, or expires for another reason, which getbook doesn't handle", undefined)
  const metadata = item && findElement(item, ADEPT_NAMESPACE, "metadata")
  const readMetadata = (name: string) => {
    const element = metadata && findElement(metadata, DC_NAMESPACE, name)
    return element && getText(element).trim()
  }
  if (readMetadata("format") === "application/pdf")
    return err("this book is a PDF, and getbook only handles epubs", undefined)

  const address = readText(root, ADEPT_NAMESPACE, "operatorURL")
  if (isErr(address)) return address
  const storeUrl = toHttpUrl(address)
  if (isErr(storeUrl)) return storeUrl

  return { title: readMetadata("title"), storeUrl, document }
}
