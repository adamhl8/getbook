import { describe, expect, it } from "bun:test"

import { makeTempDir } from "@adamhl8/configs/test"

import { buildErrorReply, startAdeptServer } from "#__tests__/adept-server.ts"
import { expectMessage, expectValue } from "#__tests__/results.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import { createRegistration, loadRegistration } from "#registration.ts"
import { register } from "#registration/register.ts"

describe("register", () => {
  it("should register with a signature the server accepts", async () => {
    using server = startAdeptServer()

    const registration = expectValue(await register(server.activationUrl))

    expect(server.requests.map(({ endpoint, vendor }) => [endpoint, vendor])).toStrictEqual([
      ["ActivationServiceInfo", "byteBooks"],
      ["AuthenticationServiceInfo", "byteBooks"],
      ["SignInDirect", "byteBooks"],
      ["Activate", "byteBooks"],
    ])
    expect(registration.activationUrl).toBe(server.activationUrl)
    expect(registration.credentials.adobe).toBeDefined()
  })

  it("should make a registration that can be saved and loaded", async () => {
    using server = startAdeptServer()
    const folder = await makeTempDir()

    const created = expectValue(await createRegistration(folder, async () => register(server.activationUrl)))
    const loaded = expectValue(await loadRegistration(folder))

    expect(loaded?.device).toBe(created.device)
    expect(loaded?.licenseKey.equals(created.licenseKey)).toBe(true)
  })

  it("should send an anonymous sign-in with an empty name and password", async () => {
    using server = startAdeptServer()

    const { deviceKey } = expectValue(await register(server.activationUrl))

    expect(server.signIns).toMatchObject([{ method: "anonymous", username: "", password: "" }])
    expect(server.signIns[0]?.deviceKey.toString("base64")).toBe(deviceKey)
  })

  it("should add the scheme that an address from the server lacks", async () => {
    const reply = `<activationToken xmlns="${ADEPT_NAMESPACE}">
      <device>urn:uuid:1</device><fingerprint>AAAA</fingerprint><deviceType>standalone</deviceType>
      <activationURL>activate.example/adept</activationURL></activationToken>`
    using server = startAdeptServer({ replies: { Activate: [reply] } })

    const registration = expectValue(await register(server.activationUrl))

    expect(registration.activationUrl).toBe("http://activate.example/adept")
  })

  it("should work without Adobe certificates", async () => {
    using server = startAdeptServer({ hasAdobe: false })

    const { credentials } = expectValue(await register(server.activationUrl))

    expect(Object.keys(credentials)).toStrictEqual(["byteBooks"])
  })

  it("should leave out Adobe credentials that don't open, because loading would refuse them", async () => {
    using server = startAdeptServer({ hasBrokenAdobe: true })

    const { credentials } = expectValue(await register(server.activationUrl))

    expect(Object.keys(credentials)).toStrictEqual(["byteBooks"])
  })

  it("should not accept a server with an expired certificate", async () => {
    using server = startAdeptServer({ hasExpiredCertificate: true })

    expect(expectMessage(await register(server.activationUrl))).toContain("certificate has expired")
    expect(server.requests).toHaveLength(0)
  })

  it.each(["ActivationServiceInfo", "AuthenticationServiceInfo", "SignInDirect", "Activate"])(
    "should show the server's text when %s is refused",
    async (endpoint) => {
      using server = startAdeptServer({ replies: { [endpoint]: [buildErrorReply("E_TEST_REFUSED")] } })

      expect(expectMessage(await register(server.activationUrl))).toContain("E_TEST_REFUSED")
    },
  )

  it.each([
    ["ActivationServiceInfo", "activationServiceInfo", "authURL"],
    ["AuthenticationServiceInfo", "authenticationServiceInfo", "certificate"],
    ["SignInDirect", "credentials", "pkcs12"],
    ["Activate", "activationToken", "device"],
  ])("should say what's missing from the reply to %s", async (endpoint, name, missing) => {
    using server = startAdeptServer({ replies: { [endpoint]: [`<${name} xmlns="${ADEPT_NAMESPACE}"/>`] } })

    expect(expectMessage(await register(server.activationUrl))).toContain(`'${missing}'`)
  })
})
