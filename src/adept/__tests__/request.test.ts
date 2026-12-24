import { describe, expect, it } from "bun:test"

import bun from "bun"

import { buildErrorReply } from "#__tests__/adept-server.ts"
import { expectMessage, expectValue } from "#__tests__/results.ts"
import { getErrorData, requireReply, sendRequest, toHttpUrl } from "#adept/request.ts"
import { ADEPT_NAMESPACE } from "#namespaces.ts"
import { parseXml } from "#xml.ts"

const serveOnce = (respond: (request: Request) => Response) =>
  bun.serve({ port: 0, hostname: "127.0.0.1", fetch: respond })

describe("toHttpUrl", () => {
  it.each([
    ["http://store.example/fulfillment", "http://store.example/fulfillment"],
    ["https://store.example", "https://store.example"],
    ["HTTPS://store.example", "HTTPS://store.example"],
    ["store.example:8080/fulfillment", "http://store.example:8080/fulfillment"],
  ])("should turn %s into %s", (address, expected) => {
    expect(toHttpUrl(address)).toBe(expected)
  })

  it.each(["file:///etc/hosts", "ftp://store.example/book.epub", "http://", ""])("should refuse '%s'", (address) => {
    expect(expectMessage(toHttpUrl(address))).toContain(`'${address}'`)
  })
})

describe("sendRequest", () => {
  it("should send the headers the real app sends", async () => {
    const received: { method: string; headers: Headers; body: string }[] = []
    using server = bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        received.push({ method: request.method, headers: request.headers, body: await request.text() })
        return new Response(`<success xmlns="${ADEPT_NAMESPACE}"/>`)
      },
    })

    expectValue(await sendRequest(server.url.href))
    expectValue(await sendRequest(server.url.href, "<request/>"))

    expect(received.map(({ method, body }) => [method, body])).toStrictEqual([
      ["GET", ""],
      ["POST", "<request/>"],
    ])
    expect(received[0]?.headers.get("content-type")).toBeFalsy()
    expect(received[1]?.headers.get("content-type")).toBe("application/vnd.adobe.adept+xml")

    for (const { headers } of received) {
      expect(headers.get("user-agent")).toBe("book2png")
      expect(headers.get("accept")).toBe("*/*")
    }
  })

  it("should name the address and the status when the reply isn't XML", async () => {
    using server = serveOnce(() => new Response("<html><p>Down for maintenance<br></html>", { status: 503 }))

    const message = expectMessage(await sendRequest(`${server.url.origin}/Auth`))

    expect(message).toContain(`${server.url.origin}/Auth`)
    expect(message).toContain("503")
  })

  it("should name the address and the status when the reply is a well-formed web page", async () => {
    const page = "<html><body><h1>Service Unavailable</h1></body></html>"
    using server = serveOnce(() => new Response(page, { status: 503 }))

    const message = expectMessage(await sendRequest(server.url.href))

    expect(message).toContain(server.url.href)
    expect(message).toContain("503")
  })

  it("should read an error reply whatever its status is", async () => {
    using server = serveOnce(() => new Response(buildErrorReply("E_TEST"), { status: 500 }))

    const reply = expectValue(await sendRequest(server.url.href))

    expect(getErrorData(reply)).toBe("E_TEST")
  })

  it("should fail when nothing answers", async () => {
    const server = serveOnce(() => new Response())
    const { href } = server.url
    await server.stop(true)

    expect(expectMessage(await sendRequest(href))).toContain(`failed to reach '${href}'`)
  })
})

describe("requireReply", () => {
  it("should return the reply it asked for", () => {
    const reply = expectValue(parseXml(`<success xmlns="${ADEPT_NAMESPACE}"/>`))

    expect(requireReply(reply, "success")).toBe(reply)
  })

  it("should show an error as the server wrote it", () => {
    const reply = expectValue(parseXml(buildErrorReply("E_TEST http://store.example some detail")))

    expect(expectMessage(requireReply(reply, "success"))).toContain("E_TEST http://store.example some detail")
  })

  it("should refuse any other reply", () => {
    const reply = expectValue(parseXml("<html/>"))

    const message = expectMessage(requireReply(reply, "success"))

    expect(message).toContain("'success'")
    expect(message).toContain("'html'")
  })
})
