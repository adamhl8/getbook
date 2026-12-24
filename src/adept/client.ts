// Ported from calibre-plugin/libadobe.py and libadobeAccount.py in the ACSM Input Plugin
// Copyright (c) 2021-2026 Leseratte10

import { Buffer } from "node:buffer"

import type { XML } from "bun"

import { ADEPT_NAMESPACE } from "#namespaces.ts"

export const BYTEBOOKS_URL = "https://activate.dtsbytebooks.com/adept"

const SOFTWARE_VERSION = "12.5.4.HOBBES_VERSION_BUILD_NUMBER_X"
const CLIENT_VERSION = "com.dtsbytebooks.digitaleditions.exe v5.0.76"
const CLIENT_OS = "Windows 8"
const CLIENT_LOCALE = "en"
/** The real app has this typo too. */
const PRODUCT_NAME = "ByteBooks Digitial Editions"

/** The milliseconds from year 0 to 1970, because a nonce counts from year 0. */
const YEAR_ZERO_OFFSET = 62_167_219_200_000n
const NONCE_LENGTH = 12
const REQUEST_LIFETIME = 10 * 60 * 1000

/** Builds an element with the `adept` prefix. */
export const buildElement = (name: string, ...children: (XML.NodeInput | string)[]): XML.NodeInput => ({
  name: `adept:${name}`,
  children,
})

/** Builds a request's root element, which declares the `adept` prefix. */
export const buildDocument = (
  name: string,
  attributes: Record<string, string>,
  children: XML.NodeInput[],
): XML.NodeInput => ({
  name: `adept:${name}`,
  attributes: { "xmlns:adept": ADEPT_NAMESPACE, ...attributes },
  children,
})

/** Builds the elements that let a server refuse a request it already got, or one that's too old. */
export const buildNonce = (): XML.NodeInput[] => {
  const now = Date.now()
  const nonce = Buffer.alloc(NONCE_LENGTH)
  nonce.writeBigUInt64LE(BigInt(now) + YEAR_ZERO_OFFSET)
  const expiration = `${new Date(now + REQUEST_LIFETIME).toISOString().slice(0, 19)}Z`
  return [buildElement("nonce", nonce.toString("base64")), buildElement("expiration", expiration)]
}

/** Builds the elements that describe the app getbook acts as. */
export const buildClientInfo = (): XML.NodeInput[] => [
  buildElement("clientOS", CLIENT_OS),
  buildElement("clientLocale", CLIENT_LOCALE),
  buildElement("clientVersion", CLIENT_VERSION),
]

export interface TargetDevice {
  deviceType: string
  fingerprint: string
}

export const buildTargetDevice = (device: TargetDevice, ...extra: XML.NodeInput[]): XML.NodeInput =>
  buildElement(
    "targetDevice",
    buildElement("softwareVersion", SOFTWARE_VERSION),
    ...buildClientInfo(),
    buildElement("deviceType", device.deviceType),
    buildElement("productName", PRODUCT_NAME),
    buildElement("fingerprint", device.fingerprint),
    ...extra,
  )
