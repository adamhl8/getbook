import { describe, expect, it } from "bun:test"

import { expectMessage, expectValue } from "#__tests__/results.ts"
import { findElement, findElements, getAttribute, getText, parseXml, readText } from "#xml.ts"

describe("parseXml", () => {
  it("should resolve default, prefixed, and inherited namespaces", () => {
    const root = expectValue(
      parseXml(`<a xmlns="urn:one" xmlns:p="urn:two"><p:b><c/></p:b><d xmlns="urn:three"/><e xmlns=""/></a>`),
    )

    expect(root).toMatchObject({
      name: "a",
      namespace: "urn:one",
      attributes: [],
      children: [
        { name: "b", namespace: "urn:two", children: [{ name: "c", namespace: "urn:one" }] },
        { name: "d", namespace: "urn:three" },
        { name: "e", namespace: "" },
      ],
    })
  })

  it("should give an unprefixed attribute no namespace", () => {
    const root = expectValue(parseXml(`<a xmlns="urn:one" xmlns:p="urn:two" b="1" p:b="2" xml:lang="en"/>`))

    expect(root.attributes).toStrictEqual([
      { name: "b", namespace: "", value: "1" },
      { name: "b", namespace: "urn:two", value: "2" },
      { name: "lang", namespace: "http://www.w3.org/XML/1998/namespace", value: "en" },
    ])
    expect(getAttribute(root, "b")).toBe("1")
    expect(getAttribute(root, "b", "urn:two")).toBe("2")
    expect(getAttribute(root, "c")).toBeUndefined()
  })

  it("should join the text around a comment", () => {
    const root = expectValue(parseXml("<a>Book <!-- comment --><?note x?> title</a>"))

    expect(root.children).toStrictEqual(["Book  title"])
  })

  it("should refuse a prefix that isn't declared", () => {
    expect(expectMessage(parseXml("<a><p:b/></a>"))).toContain("'p'")
    expect(expectMessage(parseXml(`<a p:b="1"/>`))).toContain("'p'")
  })

  it("should refuse XML that isn't well-formed", () => {
    expect(expectMessage(parseXml("<a><b></a>"))).toContain("failed to parse the XML")
  })
})

describe("finding elements", () => {
  const root = expectValue(
    parseXml(`<a xmlns="urn:one"><b><c> first </c></b><b><c>second</c></b><b xmlns="urn:two"><c>other</c></b><d/></a>`),
  )

  it("should find every element at a path", () => {
    expect(findElements(root, "urn:one", "b", "c").map(getText)).toStrictEqual([" first ", "second"])
    expect(findElement(root, "urn:two", "b")).toBeDefined()
    expect(findElement(root, "urn:one", "c")).toBeUndefined()
  })

  it("should trim the text it reads", () => {
    expect(readText(root, "urn:one", "b", "c")).toBe("first")
  })

  it("should say which path is missing", () => {
    expect(expectMessage(readText(root, "urn:one", "b", "x"))).toBe("'b/x' is missing")
    expect(expectMessage(readText(root, "urn:one", "d"))).toBe("'d' is missing")
  })
})
