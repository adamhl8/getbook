import { describe, expect, it, setDefaultTimeout } from "bun:test"
import { Buffer } from "node:buffer"
import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

import { createShell, makeTempDir, minimalEnv } from "@adamhl8/configs/test"
import bun from "bun"

import type { AcsmParts } from "#__tests__/acsm.ts"
import { buildAcsm } from "#__tests__/acsm.ts"
import type { AdeptServerOptions } from "#__tests__/adept-server.ts"
import { startAdeptServer } from "#__tests__/adept-server.ts"
import type { TestFile } from "#__tests__/locked-epub.ts"
import { BASE_FILES, buildPackageFile, COMPRESSED, makeLockedEpub } from "#__tests__/locked-epub.ts"
import { expectValue } from "#__tests__/results.ts"
import { registerAs } from "#__tests__/test-registration.ts"
import { readArchive } from "#epub/archive.ts"
import { createRegistration } from "#registration.ts"

const CLI_PATH = path.join(import.meta.dir, "../index.ts")

// Every test starts the command at the same time, which takes longer than the default 5 seconds on a busy machine.
setDefaultTimeout(60_000)

interface SetUpOptions {
  files?: TestFile[]
  acsm?: AcsmParts
  serverOptions?: AdeptServerOptions
}

/** Makes a home folder with a registration and an `.acsm`, and starts the server that both point at. */
const setUp = async (options: SetUpOptions = {}) => {
  const { files = BASE_FILES, acsm, serverOptions } = options
  const server = startAdeptServer({ book: await makeLockedEpub({ files }), ...serverOptions })
  // Resolve the symlink in macOS's temp path, so `HOME` matches the working directory that the command sees.
  const home = await fs.realpath(await makeTempDir())
  const registrationFolder = path.join(home, ".config/getbook")
  // The folder must never be empty here, because the command would then register with the real ByteBooks.
  const register = registerAs(server.addRegistration())
  expectValue(await createRegistration(registrationFolder, register))

  const books = path.join(home, "books")
  const env = minimalEnv({ HOME: home })
  const acsmPath = path.join(books, "URLLink.acsm")
  await bun.write(acsmPath, buildAcsm({ title: "Quarterlife", operatorUrl: server.storeUrl, ...acsm }))

  return {
    server,
    books,
    acsmPath,
    epubPath: path.join(books, "Quarterlife.epub"),
    registrationFolder,
    env,
    run: createShell({ cwd: books, env, throws: false }),
    getEndpoints: () => server.requests.map(({ endpoint }) => endpoint),
    [Symbol.dispose]: server[Symbol.dispose],
  }
}

describe("getbook", () => {
  it("should describe its argument in the help", async () => {
    using setup = await setUp()

    const { exitCode, stdout } = await setup.run`bun ${CLI_PATH} --help`

    expect(exitCode).toBe(0)
    expect(stdout).toContain("FILE")
  })

  it("should refuse a file that isn't an .acsm", async () => {
    using setup = await setUp()

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} ${import.meta.path}`

    expect(exitCode).not.toBe(0)
    expect(stderr).toContain(".acsm")
  })

  it("should turn an .acsm into an epub", async () => {
    using setup = await setUp({ serverOptions: { isNewStore: true } })
    const registrationFile = path.join(setup.registrationFolder, "registration.json")
    const registration = await bun.file(registrationFile).text()

    const { exitCode, stdout, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(stderr.split("\n")).toStrictEqual(['Claiming "Quarterlife"', "Downloading", "Removing the DRM"])
    expect(stdout).toBe("Saved ~/books/Quarterlife.epub")
    expect(exitCode).toBe(0)

    const epub = Buffer.from(await bun.file(setup.epubPath).bytes())
    const entries = expectValue(await readArchive(epub))
    const contents = entries.map((entry) => [entry.path, entry.data.toString()])

    expect(contents).toStrictEqual(BASE_FILES.map((file) => [file.path, file.data.toString()]))
    expect(await bun.file(registrationFile).text()).toBe(registration)
    expect(setup.getEndpoints()).toStrictEqual(["Fulfill", "Auth", "InitLicenseService", "Fulfill", "book.epub"])
    expect(await bun.file(setup.acsmPath).exists()).toBe(true)
  })

  it("should not introduce itself to a store it knows", async () => {
    using setup = await setUp()

    const { exitCode } = await setup.run`bun ${CLI_PATH} ${setup.acsmPath}`

    expect(exitCode).toBe(0)
    expect(setup.getEndpoints()).toStrictEqual(["Fulfill", "book.epub"])
  })

  it("should not replace an epub that appears while it runs", async () => {
    using setup = await setUp({
      serverOptions: {
        onDownload: async (): Promise<void> => {
          await bun.write(setup.epubPath, "mine")
        },
      },
    })

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stderr).toContain("'~/books/Quarterlife.epub' already exists")
    expect(await bun.file(setup.epubPath).text()).toBe("mine")
    expect(await fs.readdir(setup.books)).toHaveLength(2)
  })

  it("should stop when the epub already exists", async () => {
    using setup = await setUp()
    await bun.write(setup.epubPath, "mine")

    const { exitCode, stdout, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stdout).toBe("")
    expect(stderr).toContain("~/books/Quarterlife.epub")
    expect(await bun.file(setup.epubPath).text()).toBe("mine")
    expect(setup.server.requests).toHaveLength(0)
  })

  it("should refuse a PDF without contacting anyone", async () => {
    using setup = await setUp({ acsm: { format: "application/pdf" } })

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stderr).toContain("only handles epubs")
    expect(setup.server.requests).toHaveLength(0)
  })

  it("should refuse a loan without contacting anyone", async () => {
    using setup = await setUp({ acsm: { displayLimit: "<until>2027-01-01T00:00:00Z</until>" } })

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stderr).toContain("loan")
    expect(setup.server.requests).toHaveLength(0)
  })

  it("should accept an extension in upper case", async () => {
    using setup = await setUp()
    await fs.rename(setup.acsmPath, path.join(setup.books, "BOOK.ACSM"))

    const { exitCode } = await setup.run`bun ${CLI_PATH} BOOK.ACSM`

    expect(exitCode).toBe(0)
  })

  it("should warn once about a store whose certificate isn't valid", async () => {
    using setup = await setUp({ serverOptions: { hasExpiredCertificate: true } })

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(0)
    expect(stderr.split("\n").filter((line) => line.includes("certificate"))).toHaveLength(1)
  })

  it("should stop on a damaged registration, and leave it alone", async () => {
    using setup = await setUp()
    const registrationFile = path.join(setup.registrationFolder, "registration.json")
    await bun.write(registrationFile, "{")

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stderr).toContain("restore a backup")
    expect(await bun.file(registrationFile).text()).toBe("{")
    expect(setup.server.requests).toHaveLength(0)
  })

  it("should print warnings and still save", async () => {
    const packageFile = buildPackageFile({ pages: ["page.xhtml", "gone.xhtml"] })
    const files = BASE_FILES.map((file) => (file.path === packageFile.path ? packageFile : file))
    using setup = await setUp({ files })

    const { exitCode, stdout, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(0)
    expect(stdout).toBe("Saved ~/books/Quarterlife.epub")
    expect(stderr).toContain("Warning: the page 'OEBPS/gone.xhtml' is missing from the book")
  })

  it("should save nothing when part of the book is still locked", async () => {
    const lockedImage: TestFile = { path: "cover.jpg", data: "cover", lock: COMPRESSED, key: randomBytes(16) }
    using setup = await setUp({ files: [...BASE_FILES, lockedImage] })

    const { exitCode, stdout, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stdout).toBe("")
    expect(stderr).toContain("the book is claimed, so it's safe to run this again")
    expect(stderr).toContain("'cover.jpg'")
    expect(await fs.readdir(setup.books)).toStrictEqual(["URLLink.acsm"])
  })

  it("should say that a loan is claimed", async () => {
    using setup = await setUp({ serverOptions: { isLoan: true } })

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stderr).toContain("library loan")
    expect(stderr).toContain("It's claimed now")
    expect(stderr).not.toContain("failed to claim")
  })

  it("should say that the book is claimed when the store's reply can't be used", async () => {
    using setup = await setUp({ serverOptions: { downloadUrl: "file:///etc/hosts" } })

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(1)
    expect(stderr).toContain("the book is claimed, so it's safe to run this again")
    expect(stderr).toContain("'file:///etc/hosts'")
    expect(stderr).not.toContain("failed to claim")
  })

  it("should refuse a folder it can't write to without contacting anyone", async () => {
    using setup = await setUp()
    await fs.chmod(setup.books, 0o500)

    const { exitCode, stderr } = await setup.run`bun ${CLI_PATH} URLLink.acsm`
    await fs.chmod(setup.books, 0o700)

    expect(exitCode).toBe(1)
    expect(stderr).toContain("can't write to '~/books'")
    expect(setup.server.requests).toHaveLength(0)
  })

  it("should be able to run again after being killed while saving", async () => {
    // The book is big enough that writing it takes much longer than noticing its file.
    using setup = await setUp({ files: [...BASE_FILES, { path: "big.bin", data: randomBytes(20_000_000) }] })
    const command = bun.spawn(["bun", CLI_PATH, "URLLink.acsm"], { cwd: setup.books, env: setup.env, stderr: "ignore" })

    // oxlint-disable-next-line no-await-in-loop - it waits for the command to start saving
    while (command.exitCode === null && (await fs.readdir(setup.books)).length === 1);
    command.kill("SIGKILL")
    await command.exited

    expect(command.signalCode).toBe("SIGKILL")
    expect(await bun.file(setup.epubPath).exists()).toBe(false)

    const { exitCode } = await setup.run`bun ${CLI_PATH} URLLink.acsm`

    expect(exitCode).toBe(0)
  })

  it("should leave no partial epub when the write fails halfway", async () => {
    using setup = await setUp({ files: [...BASE_FILES, { path: "big.bin", data: randomBytes(200_000) }] })

    // The shell limits how big a file can get, which stands in for a full disk.
    const script = `trap '' XFSZ; ulimit -f 64; exec bun '${CLI_PATH}' URLLink.acsm`
    const { exitCode, stderr } = await setup.run`bash -c ${script}`

    expect(exitCode).toBe(1)
    expect(stderr).toContain("failed to save")
    expect(await fs.readdir(setup.books)).toStrictEqual(["URLLink.acsm"])
  })
})
