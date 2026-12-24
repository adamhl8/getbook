import type { Buffer } from "node:buffer"
import path from "node:path"

import { makeTempDir } from "@adamhl8/configs/test"
import bun, { XML } from "bun"

import { ADEPT_NAMESPACE, DC_NAMESPACE } from "#namespaces.ts"

export interface AcsmParts {
  title?: string
  format?: string
  operatorUrl?: string
  /** The XML inside `display`, which says how long a loan can be read. */
  displayLimit?: string
}

const buildOptional = (name: string, text: string | undefined): XML.NodeInput | undefined =>
  text === undefined ? undefined : { name, children: [text] }

export const buildAcsm = (parts: AcsmParts): string => {
  const { title, format = "application/epub+zip", operatorUrl, displayLimit = "" } = parts
  const licenseToken = XML.parse(
    `<licenseToken><permissions><display>${displayLimit}</display><play/></permissions></licenseToken>`,
    { compact: false },
  )

  return XML.stringify({
    name: "fulfillmentToken",
    attributes: { fulfillmentType: "buy", auth: "user", xmlns: ADEPT_NAMESPACE },
    children: [
      buildOptional("operatorURL", operatorUrl),
      {
        name: "resourceItemInfo",
        children: [
          {
            name: "metadata",
            attributes: { "xmlns:dc": DC_NAMESPACE },
            children: [buildOptional("dc:title", title), buildOptional("dc:format", format)],
          },
          licenseToken,
        ],
      },
      { name: "hmac", children: ["AAAA"] },
    ],
  })
}

/** Writes an `.acsm` to a new temp folder, and returns its path. */
export const writeAcsm = async (content: string | Buffer): Promise<string> => {
  const file = path.join(await makeTempDir(), "URLLink.acsm")
  await bun.write(file, content)
  return file
}
