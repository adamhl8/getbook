#!/usr/bin/env bun
import type { Buffer } from "node:buffer"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import process from "node:process"

import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr, messageChain } from "ts-explicit-errors"

import { BYTEBOOKS_URL } from "#adept/client.ts"
import { unlockEpub } from "#epub.ts"
import { writeNewFile } from "#new-file.ts"
import { getOutputPath } from "#output-path.ts"
import { parseCommandLine } from "#program.ts"
import type { Registration } from "#registration.ts"
import { createRegistration, loadRegistration } from "#registration.ts"
import { register } from "#registration/register.ts"
import { CLAIMED_MESSAGE, claimBook } from "#store/claim.ts"
import { downloadBook } from "#store/download.ts"
import { readVoucher } from "#voucher.ts"

const HOME = os.homedir()
const REGISTRATION_FOLDER = path.join(HOME, ".config/getbook")

const printProgress = (message: string) => {
  console.error(message)
}

const printedWarnings = new Set<string>()

/** Prints a warning, unless it's the same as an earlier one. A store's certificate causes one for every request. */
const printWarning = (warning: string) => {
  if (!printedWarnings.has(warning)) printProgress(`Warning: ${warning}`)
  printedWarnings.add(warning)
}

const formatPath = (file: string) => (file.startsWith(HOME + path.sep) ? `~${file.slice(HOME.length)}` : file)

/** Checks for anything at the path, including the folders that Apple Books uses as epubs. */
const checkOutputIsFree = async (outputPath: string): Promise<Result> => {
  const stats = await attempt(async () => fs.lstat(outputPath))
  if (!isErr(stats)) return err(`'${formatPath(outputPath)}' already exists`, undefined)
}

const checkFolderIsWritable = async (folder: string): Promise<Result> => {
  const accessResult = await attempt(async () => fs.access(folder, fs.constants.W_OK))
  if (isErr(accessResult)) return err(`can't write to '${formatPath(folder)}'`, accessResult)
}

const getRegistration = async (): Promise<Result<Registration>> => {
  const savedRegistration = await loadRegistration(REGISTRATION_FOLDER)
  if (savedRegistration) return savedRegistration

  printProgress("Registering with ByteBooks")
  const registration = await createRegistration(REGISTRATION_FOLDER, async () => {
    const registered = await register(BYTEBOOKS_URL)
    return isErr(registered) ? err("failed to register with ByteBooks", registered) : registered
  })
  if (isErr(registration)) return registration

  const file = formatPath(path.join(REGISTRATION_FOLDER, "registration.json"))
  printProgress(`Saved the registration to ${file}. Back it up, because the books you claim are tied to it.`)
  return registration
}

const saveEpub = async (outputPath: string, content: Buffer): Promise<Result> => {
  const newFile = { folder: path.dirname(outputPath), content, mode: 0o666 }
  const saveResult = await writeNewFile(newFile, async (temporaryFile) => {
    // Check again, because a rename replaces a file. A link wouldn't, but some drives don't support those.
    const outputResult = await checkOutputIsFree(outputPath)
    return isErr(outputResult) ? outputResult : attempt(async () => fs.rename(temporaryFile, outputPath))
  })
  if (isErr(saveResult)) return err(`failed to save '${formatPath(outputPath)}'`, saveResult)
}

const saveBook = async (downloadUrl: string, bookKey: Buffer | undefined, outputPath: string): Promise<Result> => {
  printProgress("Downloading")
  const download = await downloadBook(downloadUrl, printWarning)
  if (isErr(download)) return download

  printProgress("Removing the DRM")
  const epub = await unlockEpub(download, bookKey)
  if (isErr(epub)) return epub
  for (const warning of epub.warnings) printWarning(warning)

  return saveEpub(outputPath, epub.bytes)
}

const getBook = async (): Promise<Result> => {
  const acsmPath = path.resolve(parseCommandLine().acsmPath)
  const voucher = await readVoucher(acsmPath)
  if (isErr(voucher)) return voucher
  const outputPath = getOutputPath(acsmPath, voucher.title)
  const outputResult = await checkOutputIsFree(outputPath)
  if (isErr(outputResult)) return outputResult
  const folderResult = await checkFolderIsWritable(path.dirname(outputPath))
  if (isErr(folderResult)) return folderResult

  const registration = await getRegistration()
  if (isErr(registration)) return registration

  printProgress(`Claiming "${voucher.title ?? path.basename(acsmPath)}"`)
  const claim = await claimBook({
    voucher,
    registration,
    onWait: () => {
      printProgress("Waiting for the store to recognize this registration")
    },
    warn: printWarning,
  })
  if (isErr(claim)) return claim

  const saveResult = await saveBook(claim.downloadUrl, claim.bookKey, outputPath)
  if (isErr(saveResult)) return err(CLAIMED_MESSAGE, saveResult)
  console.log(`Saved ${formatPath(outputPath)}`)
}

const main = async (): Promise<number> => {
  const result = await getBook()
  if (isErr(result)) {
    console.error(messageChain(result))
    return 1
  }

  return 0
}

process.exitCode = await main()
