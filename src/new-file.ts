import type { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

import type { Result } from "ts-explicit-errors"
import { attempt, isErr } from "ts-explicit-errors"

export interface NewFile {
  folder: string
  content: Buffer | string
  mode: number
}

/**
 * Writes a whole file under a temporary name, and then has `place` give it the real one. That way, being stopped
 * halfway can't leave part of a file under the real name.
 */
export const writeNewFile = async (
  newFile: NewFile,
  place: (temporaryFile: string) => Promise<Result>,
): Promise<Result> => {
  const { folder, content, mode } = newFile
  // Use a new name each time, so that two runs can't write to the same file.
  const temporaryFile = path.join(folder, `getbook-${randomUUID()}.tmp`)

  const writeResult = await attempt(async () => {
    await using handle = await fs.open(temporaryFile, "wx", mode)
    await handle.writeFile(content)
    // Reach the disk before the file gets its real name, so a crash can't leave an empty one there.
    await handle.sync()
  })
  const newFileResult = isErr(writeResult) ? writeResult : await place(temporaryFile)
  await attempt(async () => fs.rm(temporaryFile, { force: true }))
  return newFileResult
}
