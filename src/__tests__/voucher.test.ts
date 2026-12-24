import { describe, expect, it } from "bun:test"
import { Buffer } from "node:buffer"
import path from "node:path"

import { makeTempDir } from "@adamhl8/configs/test"

import { buildAcsm, writeAcsm } from "#__tests__/acsm.ts"
import { expectMessage, expectValue } from "#__tests__/results.ts"
import { readVoucher } from "#voucher.ts"

const STORE_URL = "http://store.example/fulfillment"
const VALID_ACSM = buildAcsm({ operatorUrl: STORE_URL })

describe("readVoucher", () => {
  it("should read the title and the store's address", async () => {
    const file = await writeAcsm(buildAcsm({ title: " Tom & Jerry ", operatorUrl: ` ${STORE_URL} ` }))

    const voucher = expectValue(await readVoucher(file))

    expect(voucher.title).toBe("Tom & Jerry")
    expect(voucher.storeUrl).toBe(STORE_URL)
    expect(voucher.document.name).toBe("fulfillmentToken")
  })

  it("should read a voucher without a title", async () => {
    const voucher = expectValue(await readVoucher(await writeAcsm(VALID_ACSM)))

    expect(voucher.title).toBeUndefined()
  })

  it.each([
    ["iso-8859-1", (text: string) => Buffer.from(text, "latin1")],
    ["utf-16", (text: string) => Buffer.from(`\u{FEFF}${text}`, "utf16le")],
  ])("should read a voucher in %s", async (encoding, encode) => {
    const acsm = buildAcsm({ title: "Am\u{E9}lie", operatorUrl: STORE_URL })
    const file = await writeAcsm(encode(`<?xml version="1.0" encoding="${encoding}"?>${acsm}`))

    expect(expectValue(await readVoucher(file)).title).toBe("Am\u{E9}lie")
  })

  it("should refuse a DOCTYPE in UTF-16", async () => {
    const file = await writeAcsm(Buffer.from(`\u{FEFF}<!DOCTYPE x>${VALID_ACSM}`, "utf16le"))

    expect(expectMessage(await readVoucher(file))).toContain("DOCTYPE")
  })

  it.each([
    ["a web page", "<!DOCTYPE html><html><body>Please log in</body></html>"],
    ["a web page that isn't XML", "<!doctype html><html><br></html>"],
    ["nothing in it", ""],
  ])("should say to download a file with %s again", async (_, content) => {
    const file = await writeAcsm(content)

    const message = expectMessage(await readVoucher(file))

    expect(message).toContain(`'${file}' isn't an .acsm`)
    expect(message).toContain("download it again")
  })

  it.each(["<until>2027-01-01T00:00:00Z</until>", "<duration>1209600</duration>"])(
    "should refuse a book that can only be read for a while (%s)",
    async (displayLimit) => {
      const file = await writeAcsm(buildAcsm({ operatorUrl: STORE_URL, displayLimit }))

      expect(expectMessage(await readVoucher(file))).toContain("loan")
    },
  )

  it("should add the scheme that the store's address lacks", async () => {
    const file = await writeAcsm(buildAcsm({ operatorUrl: "store.example/fulfillment" }))

    const voucher = expectValue(await readVoucher(file))

    expect(voucher.storeUrl).toBe(STORE_URL)
  })

  it.each([
    ["a PDF", buildAcsm({ operatorUrl: STORE_URL, format: "application/pdf" }), "only handles epubs"],
    ["a DOCTYPE", `<!DOCTYPE x [<!ENTITY y "z">]>${VALID_ACSM}`, "DOCTYPE"],
    ["other XML", "<html/>", "isn't an .acsm"],
    ["the same name in another namespace", "<fulfillmentToken/>", "isn't an .acsm"],
    ["a prefix that isn't declared", "<adept:fulfillmentToken/>", "'adept'"],
    ["text that isn't XML", "hello", "failed to parse the XML"],
    ["no store address", buildAcsm({}), "'operatorURL' is missing"],
    ["a store address that isn't http", buildAcsm({ operatorUrl: "file:///etc" }), "'file:///etc'"],
  ])("should refuse a file with %s", async (_, content, message) => {
    const file = await writeAcsm(content)

    expect(expectMessage(await readVoucher(file))).toContain(message)
  })

  it("should fail when the file can't be read", async () => {
    const file = path.join(await makeTempDir(), "missing.acsm")

    expect(expectMessage(await readVoucher(file))).toContain(`failed to read '${file}'`)
  })
})
