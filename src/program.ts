import { argument, message, object, text } from "@optique/core"
import type { InferValue } from "@optique/core/parser"
import { defineProgram } from "@optique/core/program"
import { path, run } from "@optique/run"

import packageJson from "#package.json" with { type: "json" }

const parser = object({
  acsmPath: argument(path({ metavar: "FILE", mustExist: true, type: "file", extensions: [".acsm", ".ACSM"] }), {
    description: message`The .acsm file you downloaded from the store`,
  }),
})

const program = defineProgram({
  parser,
  metadata: { name: "getbook", brief: message`${text(packageJson.description)}` },
})

/** Parses the command line, or prints help, the version, or a usage error and exits. */
export const parseCommandLine = (): InferValue<typeof parser> =>
  run(program, { help: "option", version: packageJson.version })
