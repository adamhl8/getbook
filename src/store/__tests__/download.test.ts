import { describe, expect, it } from "bun:test"
import { randomBytes } from "node:crypto"

import bun from "bun"

import { EXPIRED_CERTIFICATE } from "#__tests__/adept-server.ts"
import { expectMessage, expectValue } from "#__tests__/results.ts"
import { downloadBook } from "#store/download.ts"

const BOOK = randomBytes(5000)

const warnings: string[] = []
const download = async (url: string) =>
  downloadBook(url, (message) => {
    warnings.push(message)
  })

/** Starts a server that sends these exact bytes and closes the connection. */
const serveBytes = (bytes: string) =>
  bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data: (socket) => {
        socket.end(bytes)
      },
    },
  })

describe("downloadBook", () => {
  it("should download a book", async () => {
    using server = bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(BOOK) })

    const downloaded = expectValue(await download(server.url.href))

    expect(downloaded.equals(BOOK)).toBe(true)
  })

  it("should download a book that the server compresses on the way", async () => {
    const response = new Response(bun.gzipSync(BOOK), { headers: { "Content-Encoding": "gzip" } })
    using server = bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => response })

    const downloaded = expectValue(await download(server.url.href))

    expect(downloaded.equals(BOOK)).toBe(true)
  })

  it.each([
    ["with a length", "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nPK only the start"],
    ["in chunks", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nPK on\r\n"],
  ])("should fail when a download %s stops halfway", async (_, bytes) => {
    using server = serveBytes(bytes)

    const message = expectMessage(await download(`http://127.0.0.1:${server.port}/book.epub`))

    expect(message).toContain("failed to download the book")
  })

  it("should download from a server with an expired certificate, and warn about it", async () => {
    using server = bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: EXPIRED_CERTIFICATE,
      fetch: () => new Response(BOOK),
    })

    const downloaded = expectValue(await download(server.url.href))

    expect(downloaded.equals(BOOK)).toBe(true)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(`'${server.url.host}'`)
  })

  it("should fail on an HTTP error", async () => {
    const response = new Response("gone", { status: 410 })
    using server = bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => response })

    const message = expectMessage(await download(server.url.href))

    expect(message).toContain("410")
    expect(message).toContain(server.url.href)
  })
})
