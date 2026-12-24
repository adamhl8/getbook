import { Buffer } from "node:buffer"
import path from "node:path"

/** File systems allow 255 bytes, so this leaves room for the extension and for a suffix added by another app. */
const NAME_BYTE_LIMIT = 200

/** What Windows and SMB shares don't allow in a file name. */
const FORBIDDEN_CHARACTER = /[\p{Cc}"*\/:<>?\\\|]/gv
const OUTER_SPACES_AND_DOTS = /^[\s.]+|[\s.]+$/gv

const trimName = (name: string) => name.replaceAll(OUTER_SPACES_AND_DOTS, "")

const cutToByteLimit = (name: string) => {
  let end = 0
  let byteLength = 0
  for (const character of name) {
    byteLength += Buffer.byteLength(character)
    if (byteLength > NAME_BYTE_LIMIT) break
    end += character.length
  }
  return name.slice(0, end)
}

const toFileName = (title: string) => {
  const allowed = title.replaceAll(": ", " - ").replaceAll(FORBIDDEN_CHARACTER, "-")
  // Trim again after the cut, because it can end on a space.
  return trimName(cutToByteLimit(trimName(allowed)))
}

/** Returns where to save the book: beside the `.acsm`, and named after its title when it has one. */
export const getOutputPath = (acsmPath: string, title: string | undefined): string => {
  const { dir, name: acsmName } = path.parse(acsmPath)
  const titleName = toFileName(title ?? "")
  return path.join(dir, `${titleName === "" ? acsmName : titleName}.epub`)
}
