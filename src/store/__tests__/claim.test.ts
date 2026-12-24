import { afterAll, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test"
import { randomBytes } from "node:crypto"

import bun from "bun"

import { buildAcsm, writeAcsm } from "#__tests__/acsm.ts"
import type { AdeptServerOptions } from "#__tests__/adept-server.ts"
import { buildErrorReply, startAdeptServer } from "#__tests__/adept-server.ts"
import { expectMessage, expectValue } from "#__tests__/results.ts"
import { ADEPT_NAMESPACE, DC_NAMESPACE } from "#namespaces.ts"
import type { Registration } from "#registration.ts"
import { openRegistration } from "#registration.ts"
import { claimBook } from "#store/claim.ts"
import { introduceToStore } from "#store/introduce.ts"
import { readVoucher } from "#voucher.ts"
import { findElement, getText, readText } from "#xml.ts"

// Every test makes its own RSA keys at the same time, which takes longer than the default 5 seconds on a busy machine.
setDefaultTimeout(60_000)

const BOOK = { bytes: randomBytes(8), bookKey: randomBytes(16) }
const INVALID_CERTIFICATE = buildErrorReply("E_ADEPT_INVALID_CERTIFICATE http://store.example")
const USER_UNKNOWN = buildErrorReply("E_LIC_USER_UNKNOWN http://store.example")

const makeVoucher = async (storeUrl: string, title = "Quarterlife") => {
  const file = await writeAcsm(buildAcsm({ title, operatorUrl: storeUrl }))
  return expectValue(await readVoucher(file))
}

/** Starts a server and returns a function that claims a book from it. */
const setUp = async (options: AdeptServerOptions = {}, title?: string) => {
  const server = startAdeptServer({ book: BOOK, ...options })
  const knownRegistration = expectValue(openRegistration(server.addRegistration()))
  const voucher = await makeVoucher(server.storeUrl, title)
  const warnings: string[] = []
  const warn = (message: string) => {
    warnings.push(message)
  }
  let waitCount = 0

  return {
    server,
    warnings,
    registration: knownRegistration,
    claim: async (registration: Registration = knownRegistration) =>
      claimBook({
        voucher,
        registration,
        onWait: () => {
          waitCount += 1
        },
        warn,
      }),
    introduce: async (registration: Registration = knownRegistration) =>
      introduceToStore(server.storeUrl, registration, warn),
    getEndpoints: () => server.requests.map(({ endpoint, vendor }) => `${endpoint} ${vendor}`),
    getWaitCount: () => waitCount,
    [Symbol.dispose]: server[Symbol.dispose],
  }
}

describe("claimBook", () => {
  it("should claim a book", async () => {
    using store = await setUp()

    const claim = expectValue(await store.claim())

    expect(claim).toStrictEqual({ downloadUrl: `${store.server.storeUrl}/book.epub`, bookKey: BOOK.bookKey })
    expect(store.getEndpoints()).toStrictEqual(["Fulfill byteBooks"])
  })

  it("should send the whole .acsm, and sign a title with special characters correctly", async () => {
    const title = `Tom & J\u{E9}r\u{F4}me's "Caf\u{E9}" <1>`
    using store = await setUp({}, title)

    expectValue(await store.claim())

    const body = store.server.requests[0]?.body
    const token = body && findElement(body, ADEPT_NAMESPACE, "fulfillmentToken")
    const metadata = token && findElement(token, ADEPT_NAMESPACE, "resourceItemInfo", "metadata")
    const sentTitle = metadata && findElement(metadata, DC_NAMESPACE, "title")

    expect(sentTitle && getText(sentTitle)).toBe(title)
    expect(token && readText(token, ADEPT_NAMESPACE, "hmac")).toBe("AAAA")
  })

  it("should introduce itself to a store that doesn't know it", async () => {
    using store = await setUp({ isNewStore: true })

    expectValue(await store.claim())

    expect(store.getEndpoints()).toStrictEqual([
      "Fulfill byteBooks",
      "Auth byteBooks",
      "InitLicenseService byteBooks",
      "Fulfill byteBooks",
    ])
  })

  it("should claim with the Adobe certificates from an older store", async () => {
    using store = await setUp({ replies: { Fulfill: [INVALID_CERTIFICATE], Auth: [INVALID_CERTIFICATE] } })

    expectValue(await store.claim())

    expect(store.getEndpoints()).toStrictEqual([
      "Fulfill byteBooks",
      "Auth byteBooks",
      "Auth adobe",
      "InitLicenseService adobe",
      "Fulfill adobe",
    ])
  })

  it("should claim with the Adobe certificates when only the claim refuses ByteBooks' ones", async () => {
    using store = await setUp({ replies: { Fulfill: [INVALID_CERTIFICATE, INVALID_CERTIFICATE] } })

    expectValue(await store.claim())

    expect(store.getEndpoints()).toStrictEqual([
      "Fulfill byteBooks",
      "Auth byteBooks",
      "InitLicenseService byteBooks",
      "Fulfill byteBooks",
      "Fulfill adobe",
    ])
  })

  it("should stop when the store refuses both vendors' certificates", async () => {
    using store = await setUp({ replies: { Fulfill: Array.from<string>({ length: 5 }).fill(INVALID_CERTIFICATE) } })

    expect(expectMessage(await store.claim())).toContain("E_ADEPT_INVALID_CERTIFICATE")
    expect(store.getEndpoints().filter((endpoint) => endpoint.startsWith("Fulfill"))).toHaveLength(3)
  })

  it("should show the refusal when there are no Adobe certificates", async () => {
    using store = await setUp({ replies: { Fulfill: [INVALID_CERTIFICATE, INVALID_CERTIFICATE] } })
    const { byteBooks } = store.registration.credentials

    const claim = await store.claim({ ...store.registration, credentials: { byteBooks, adobe: undefined } })

    expect(expectMessage(claim)).toContain("E_ADEPT_INVALID_CERTIFICATE")
  })

  it("should introduce itself only once, whatever the store says", async () => {
    const refusal = buildErrorReply("E_TEST_ANYTHING http://store.example detail")
    using store = await setUp({ replies: { Fulfill: [refusal, refusal] } })

    expect(expectMessage(await store.claim())).toContain("E_TEST_ANYTHING http://store.example detail")
    expect(store.server.requests).toHaveLength(4)
  })

  it("should show both refusals when introducing itself fails", async () => {
    using store = await setUp({ isNewStore: true, replies: { Auth: [buildErrorReply("E_TEST")] } })

    const message = expectMessage(await store.claim())

    expect(message).toContain("E_ADEPT_DISTRIBUTOR_AUTH")
    expect(message).toContain("E_TEST")
    expect(message).not.toContain("safe to run this again")
  })

  it("should still give its advice when introducing itself fails", async () => {
    using store = await setUp({ replies: { Fulfill: [USER_UNKNOWN], Auth: [buildErrorReply("E_TEST")] } })

    expect(expectMessage(await store.claim())).toContain("try again in a few minutes")
  })

  it.each([
    ["E_ADEPT_REQUEST_EXPIRED", "download a new one"],
    ["E_LIC_ALREADY_FULFILLED_BY_ANOTHER_USER", "another registration"],
  ])("should explain %s without trying again", async (code, explanation) => {
    using store = await setUp({ replies: { Fulfill: [buildErrorReply(code)] } })

    const message = expectMessage(await store.claim())

    expect(message).toContain(explanation)
    expect(message).toContain(code)
    expect(store.server.requests).toHaveLength(1)
  })

  it("should refuse a loan", async () => {
    using store = await setUp({ isLoan: true })

    const message = expectMessage(await store.claim())

    expect(message).toContain("loan")
    expect(message).toContain("expire")
  })

  it.each(["<until>2027-01-01T00:00:00Z</until>", "<duration>1209600</duration>"])(
    "should refuse a license that ends (%s), even when it can't be returned",
    async (displayLimit) => {
      using store = await setUp({ displayLimit })

      expect(expectMessage(await store.claim())).toContain("loan")
    },
  )

  it("should accept a store with an expired certificate, and warn about it", async () => {
    using store = await setUp({ hasExpiredCertificate: true })

    expectValue(await store.claim())

    expect(store.warnings).toHaveLength(1)
    expect(store.warnings[0]).toContain("'127.0.0.1")
  })

  it("should claim a book without a key", async () => {
    using store = await setUp({ book: { ...BOOK, bookKey: undefined } })

    expect(await store.claim()).toMatchObject({ bookKey: undefined })
  })

  it("should refuse a download link that isn't http", async () => {
    using store = await setUp({ downloadUrl: "file:///etc/hosts" })

    expect(expectMessage(await store.claim())).toContain("'file:///etc/hosts'")
  })

  it.each([
    ["no download link", "<src/>", "src"],
    ["no license", "<src>http://store.example</src>", "licenseToken"],
  ])("should refuse a reply with %s", async (_, item, missing) => {
    const reply = `<envelope xmlns="${ADEPT_NAMESPACE}"><fulfillmentResult>
      <resourceItemInfo>${item}</resourceItemInfo></fulfillmentResult></envelope>`
    using store = await setUp({ replies: { Fulfill: [reply] } })

    expect(expectMessage(await store.claim())).toContain(`${missing}' is missing`)
  })

  it("should refuse a reply that isn't about a claim", async () => {
    using store = await setUp({ replies: { Fulfill: [`<success xmlns="${ADEPT_NAMESPACE}"/>`] } })

    const message = expectMessage(await store.claim())

    expect(message).toContain("expected 'envelope'")
    expect(message).toContain("safe to run this again")
  })

  it("should say that it's safe to run again when the store's reply doesn't arrive", async () => {
    using store = await setUp({ replies: { Fulfill: ["cut off"] } })

    expect(expectMessage(await store.claim())).toContain("safe to run this again")
  })
})

describe("waiting for a store that doesn't know the registration yet", () => {
  // A mock, because the real wait takes up to a minute.
  const sleep = spyOn(bun, "sleep").mockResolvedValue()

  beforeEach(() => {
    sleep.mockClear()
  })

  afterAll(() => {
    sleep.mockRestore()
  })

  // Serial, because the tests share one mock.
  it.serial("should wait and try again", async () => {
    using store = await setUp({ replies: { Fulfill: [USER_UNKNOWN, USER_UNKNOWN, USER_UNKNOWN] } })

    expectValue(await store.claim())

    expect(store.getEndpoints().slice(0, 3)).toStrictEqual([
      "Fulfill byteBooks",
      "Auth byteBooks",
      "InitLicenseService byteBooks",
    ])
    expect(store.getWaitCount()).toBe(1)
    expect(sleep.mock.calls).toStrictEqual([[5000], [5000]])
  })

  it.serial("should give up after 12 tries", async () => {
    using store = await setUp({ replies: { Fulfill: Array.from<string>({ length: 20 }).fill(USER_UNKNOWN) } })

    const message = expectMessage(await store.claim())

    expect(message).toContain("try again")
    expect(message).toContain("E_LIC_USER_UNKNOWN")
    expect(sleep).toHaveBeenCalledTimes(12)
    expect(store.getEndpoints().filter((endpoint) => endpoint === "Fulfill byteBooks")).toHaveLength(14)
  })
})

describe("introduceToStore", () => {
  it("should introduce the registration to a store", async () => {
    using store = await setUp()
    const { server, registration } = store

    expect(expectValue(await store.introduce()).vendor).toBe("byteBooks")

    const [auth, init] = server.requests

    expect(store.getEndpoints()).toStrictEqual(["Auth byteBooks", "InitLicenseService byteBooks"])
    expect(auth?.body && readText(auth.body, ADEPT_NAMESPACE, "user")).toBe(registration.user)
    expect(auth?.body && readText(auth.body, ADEPT_NAMESPACE, "licenseCertificate")).toBe(
      registration.credentials.byteBooks.licenseCertificate,
    )
    expect(init?.body && readText(init.body, ADEPT_NAMESPACE, "operatorURL")).toBe(server.storeUrl)
  })

  it("should keep using the Adobe certificates after falling back to them", async () => {
    using store = await setUp({ replies: { Auth: [INVALID_CERTIFICATE] } })

    expect(expectValue(await store.introduce()).vendor).toBe("adobe")
    expect(store.getEndpoints()).toStrictEqual(["Auth byteBooks", "Auth adobe", "InitLicenseService adobe"])
  })

  it("should not accept an activation server with an expired certificate", async () => {
    using store = await setUp()
    using impostor = startAdeptServer({ hasExpiredCertificate: true })

    const introduced = await store.introduce({ ...store.registration, activationUrl: impostor.activationUrl })

    expect(expectMessage(introduced)).toContain("license server")
    expect(impostor.requests).toHaveLength(0)
  })

  it.each(["Auth", "InitLicenseService"])("should fail when %s is refused", async (endpoint) => {
    using store = await setUp({ replies: { [endpoint]: [buildErrorReply("E_TEST")] } })

    expect(expectMessage(await store.introduce())).toContain("E_TEST")
  })
})
