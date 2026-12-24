import { describe, expect, it } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"

import { makeTempDir } from "@adamhl8/configs/test"
import bun from "bun"
import { err, isErr } from "ts-explicit-errors"

import { expectMessage, expectValue } from "#__tests__/results.ts"
import { makeRegistration, registerAs } from "#__tests__/test-registration.ts"
import type { SavedRegistration } from "#registration.ts"
import { createRegistration, loadRegistration } from "#registration.ts"

const getMode = async (file: string) => {
  const { mode } = await fs.stat(file)
  return (mode % 0o1000).toString(8)
}

const makeFile = async () => {
  const file = path.join(await makeTempDir(), "file")
  await bun.write(file, "")
  return file
}

const create = async (folder: string, registration: SavedRegistration) =>
  createRegistration(folder, registerAs(registration))

const readSaved = async (folder: string): Promise<unknown> => bun.file(path.join(folder, "registration.json")).json()

describe("the registration", () => {
  const registration = makeRegistration()

  it("should load what it saved", async () => {
    const folder = path.join(await makeTempDir(), ".config/getbook")

    const created = expectValue(await create(folder, registration))
    const loaded = expectValue(await loadRegistration(folder))

    expect(await readSaved(folder)).toStrictEqual(registration)
    expect(loaded?.user).toBe(registration.user)
    expect(loaded?.licenseKey.equals(created.licenseKey)).toBe(true)
    expect(loaded?.credentials.byteBooks.signingKey.equals(created.credentials.byteBooks.signingKey)).toBe(true)
  })

  it("should load a registration without Adobe credentials", async () => {
    const folder = await makeTempDir()
    const byteBooksOnly = { ...registration, credentials: { byteBooks: registration.credentials.byteBooks } }

    expectValue(await create(folder, byteBooksOnly))
    const loaded = expectValue(await loadRegistration(folder))

    expect(loaded?.credentials.adobe).toBeUndefined()
  })

  it("should load a file from before, which also lists stores, and leave it alone", async () => {
    const folder = await makeTempDir()
    const file = path.join(folder, "registration.json")
    const content = JSON.stringify({ ...registration, stores: ["http://store.example/fulfillment"] })
    await bun.write(file, content)

    const loaded = expectValue(await loadRegistration(folder))

    expect(loaded?.user).toBe(registration.user)
    expect(await bun.file(file).text()).toBe(content)
  })

  it("should only be readable by the user", async () => {
    const folder = path.join(await makeTempDir(), "getbook")
    await create(folder, registration)

    expect(await getMode(folder)).toBe("700")
    expect(await getMode(path.join(folder, "registration.json"))).toBe("600")
  })

  it("should never replace a registration with a new one", async () => {
    const folder = await makeTempDir()
    await create(folder, registration)

    const second = await create(folder, makeRegistration())

    expect(expectMessage(second)).toContain("another run of getbook has just registered")
    expect(await readSaved(folder)).toStrictEqual(registration)
    expect(await fs.readdir(folder)).toStrictEqual(["registration.json"])
  })

  it("should keep one registration when two runs save at once", async () => {
    const folder = await makeTempDir()

    const results = await Promise.all(
      [makeRegistration(), makeRegistration()].map(async (created) => create(folder, created)),
    )

    expect(results.filter((result) => !isErr(result))).toHaveLength(1)
    expect(await loadRegistration(folder)).toBeDefined()
    expect(await fs.readdir(folder)).toStrictEqual(["registration.json"])
  })

  it("should refuse to save a new registration whose license key doesn't work", async () => {
    const folder = await makeTempDir()

    const created = await create(folder, { ...registration, privateLicenseKey: "AAAA" })

    expect(expectMessage(created)).toContain("license key")
    expect(await fs.readdir(folder)).toStrictEqual([])
  })

  it("should save nothing when registering fails", async () => {
    const folder = await makeTempDir()

    const created = await createRegistration(folder, registerAs(err("no reply", undefined)))

    expect(expectMessage(created)).toContain("no reply")
    expect(await fs.readdir(folder)).toStrictEqual([])
  })

  it("should not register when the folder can't be created", async () => {
    let hasRegistered = false

    const created = await createRegistration(path.join(await makeFile(), "getbook"), async () => {
      hasRegistered = true
      return registerAs(registration)()
    })

    expect(expectMessage(created)).toContain("failed to prepare")
    expect(hasRegistered).toBe(false)
  })

  it("should fail when the new registration can't be written", async () => {
    const folder = await makeTempDir()

    const created = await createRegistration(folder, async () => {
      await fs.chmod(folder, 0o500)
      return registration
    })
    await fs.chmod(folder, 0o700)

    expect(expectMessage(created)).toContain("failed to save the registration")
  })

  it("should return nothing when the folder is missing or empty", async () => {
    const folder = await makeTempDir()

    expect(await loadRegistration(folder)).toBeUndefined()
    expect(await loadRegistration(path.join(folder, "missing"))).toBeUndefined()
  })

  it("should refuse a folder with other files but no registration", async () => {
    const folder = await makeTempDir()
    await bun.write(path.join(folder, "activation.xml"), "<activationInfo/>")

    const message = expectMessage(await loadRegistration(folder))

    expect(message).toContain("activation.xml")
    expect(message).toContain("restore a backup")
  })

  it("should fail when the folder can't be read", async () => {
    const loaded = await loadRegistration(await makeFile())

    expect(expectMessage(loaded)).toContain("failed to read")
  })

  describe("when the file is damaged", () => {
    const { user: _, ...withoutUser } = registration
    const withOtherDeviceKey = { ...registration, deviceKey: makeRegistration().deviceKey }

    it.each([
      ["isn't valid JSON", "{", "JSON"],
      ["lacks a field", JSON.stringify(withoutUser), "user"],
      [
        "has a license key that doesn't work",
        JSON.stringify({ ...registration, privateLicenseKey: "AAAA" }),
        "license",
      ],
      ["has a device key that doesn't open its PKCS#12", JSON.stringify(withOtherDeviceKey), "PKCS#12"],
    ])("should refuse a file that %s, and leave it alone", async (_reason, content, detail) => {
      const folder = await makeTempDir()
      const file = path.join(folder, "registration.json")
      await bun.write(file, content)

      const message = expectMessage(await loadRegistration(folder))

      expect(message).toContain("restore a backup")
      expect(message).toContain(detail)
      expect(await bun.file(file).text()).toBe(content)
    })

    it("should not show the keys in the message", async () => {
      const folder = await makeTempDir()
      const damaged = { ...registration, deviceKey: 5 }
      await bun.write(path.join(folder, "registration.json"), JSON.stringify(damaged))

      const message = expectMessage(await loadRegistration(folder))

      expect(message).toContain("deviceKey")
      expect(message).not.toContain(registration.privateLicenseKey)
    })
  })
})
