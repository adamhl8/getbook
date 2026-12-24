import { Buffer } from "node:buffer"
import type { KeyObject } from "node:crypto"
import { createPrivateKey } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

import { type } from "arktype"
import bun from "bun"
import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

import { openPkcs12 } from "#adept/pkcs12.ts"
import { writeNewFile } from "#new-file.ts"

/** What proves the registration to a server. Every value is base64, as the server sent it. */
const savedCredentialsSchema = type({
  pkcs12: "string > 0",
  licenseCertificate: "string > 0",
  authenticationCertificate: "string > 0",
})
export type SavedCredentials = typeof savedCredentialsSchema.infer

const savedRegistrationSchema = type({
  user: "string > 0",
  device: "string > 0",
  deviceType: "string > 0",
  fingerprint: "string > 0",
  activationUrl: "string.url.http",
  deviceKey: "string > 0",
  privateLicenseKey: "string > 0",
  credentials: { byteBooks: savedCredentialsSchema, "adobe?": savedCredentialsSchema },
})
export type SavedRegistration = typeof savedRegistrationSchema.infer

/** Whose certificates a request uses. Older stores only accept Adobe's. */
export type Vendor = keyof SavedRegistration["credentials"]

/** One vendor's credentials, with the PKCS#12 opened. The certificates are base64. */
export interface Credentials {
  vendor: Vendor
  signingKey: KeyObject
  certificate: string
  licenseCertificate: string
  authenticationCertificate: string
}

/** A registration whose keys are known to work. */
export interface Registration extends Pick<
  SavedRegistration,
  "user" | "device" | "deviceType" | "fingerprint" | "activationUrl"
> {
  /** The key that unlocks the keys of books. */
  licenseKey: KeyObject
  credentials: { byteBooks: Credentials; adobe: Credentials | undefined }
}

const parseRegistration = type("string.json.parse").to(savedRegistrationSchema)

const FILE_NAME = "registration.json"

const openCredentials = (vendor: Vendor, saved: SavedCredentials, deviceKey: string): Result<Credentials> => {
  const { pkcs12, licenseCertificate, authenticationCertificate } = saved
  const opened = openPkcs12(pkcs12, deviceKey)
  if (isErr(opened)) return opened
  const { signingKey, certificate } = opened
  return {
    vendor,
    signingKey,
    certificate: certificate.toString("base64"),
    licenseCertificate,
    authenticationCertificate,
  }
}

/** Opens the registration's keys. All of them have to work, because a book claimed without them would stay locked. */
export const openRegistration = (saved: SavedRegistration): Result<Registration> => {
  const { user, device, deviceType, fingerprint, activationUrl, deviceKey, privateLicenseKey, credentials } = saved
  const byteBooks = openCredentials("byteBooks", credentials.byteBooks, deviceKey)
  if (isErr(byteBooks)) return byteBooks
  const adobe = credentials.adobe && openCredentials("adobe", credentials.adobe, deviceKey)
  if (isErr(adobe)) return adobe

  const licenseKey = attempt(() =>
    createPrivateKey({ key: Buffer.from(privateLicenseKey, "base64"), format: "der", type: "pkcs8" }),
  )
  if (isErr(licenseKey)) return err("failed to read the private license key", licenseKey)

  return { user, device, deviceType, fingerprint, activationUrl, licenseKey, credentials: { byteBooks, adobe } }
}

const readRegistration = (content: string): Result<Registration> => {
  const saved = parseRegistration(content)
  return saved instanceof type.errors ? err(saved.summary, undefined) : openRegistration(saved)
}

const hasCode = (error: Error, code: string) => "code" in error && error.code === code

/** Loads the saved registration, or returns `undefined` when the folder is missing or empty. */
export const loadRegistration = async (folder: string): Promise<Result<Registration | undefined>> => {
  const fileNames = await attempt(async () => fs.readdir(folder))
  if (isErr(fileNames)) return hasCode(fileNames, "ENOENT") ? undefined : err(`failed to read '${folder}'`, fileNames)
  if (fileNames.length === 0) return undefined

  const file = path.join(folder, FILE_NAME)
  if (!fileNames.includes(FILE_NAME)) {
    const found = fileNames.join(", ")
    return err(`'${file}' is missing, but its folder has other files (${found}), so restore a backup`, undefined)
  }

  const content = await attempt(async () => bun.file(file).text())
  if (isErr(content)) return err("failed to read the registration", content)
  const registration = readRegistration(content)
  if (isErr(registration)) return err(`'${file}' is damaged, so restore a backup`, registration)
  return registration
}

/** Registers, and saves the result for only this user to read. It never replaces a saved registration. */
export const createRegistration = async (
  folder: string,
  register: () => Promise<Result<SavedRegistration>>,
): Promise<Result<Registration>> => {
  // Prepare the folder first, so that a problem with it is found before registering.
  const folderResult = await attempt(async () => {
    await fs.mkdir(folder, { recursive: true, mode: 0o700 })
    await fs.chmod(folder, 0o700)
  })
  if (isErr(folderResult)) return err(`failed to prepare '${folder}'`, folderResult)

  const created = await register()
  if (isErr(created)) return created
  const registration = openRegistration(created)
  if (isErr(registration)) return err("the new registration isn't usable", registration)

  const content = `${JSON.stringify(created, undefined, 2)}\n`
  // A link fails when the file exists, but a rename would replace it.
  const saveResult = await writeNewFile({ folder, content, mode: 0o600 }, async (temporaryFile) =>
    attempt(async () => fs.link(temporaryFile, path.join(folder, FILE_NAME))),
  )
  if (!isErr(saveResult)) return registration
  return hasCode(saveResult, "EEXIST")
    ? err("another run of getbook has just registered, so run this again to use that registration", saveResult)
    : err("failed to save the registration", saveResult)
}
