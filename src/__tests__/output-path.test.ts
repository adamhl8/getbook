import { describe, expect, it } from "bun:test"

import { getOutputPath } from "#output-path.ts"

describe("getOutputPath", () => {
  it.each([
    ["Quarterlife", "Quarterlife.epub"],
    ["Dune: Part One", "Dune - Part One.epub"],
    ["Either/Or", "Either-Or.epub"],
    ["What?", "What-.epub"],
    ["One\nTwo", "One-Two.epub"],
    [" ..Hidden. ", "Hidden.epub"],
    ["...", "URLLink.epub"],
    [undefined, "URLLink.epub"],
    ["\u{E9}".repeat(150), `${"\u{E9}".repeat(100)}.epub`],
    [`${"a".repeat(199)}\u{1F4D6}`, `${"a".repeat(199)}.epub`],
    [`${"a".repeat(199)} b`, `${"a".repeat(199)}.epub`],
  ])("should turn the title %j into %j", (title, fileName) => {
    expect(getOutputPath("/books/URLLink.acsm", title)).toBe(`/books/${fileName}`)
  })

  it("should use the .acsm's name whatever case its extension has", () => {
    expect(getOutputPath("/books/URLLink.ACSM", undefined)).toBe("/books/URLLink.epub")
  })
})
