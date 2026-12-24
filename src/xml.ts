import { XML } from "bun"
import type { Result } from "ts-explicit-errors"
import { attempt, err, isErr } from "ts-explicit-errors"

/** An element with its namespaces resolved, and without comments and processing instructions. */
export interface XmlElement {
  /** The name without its prefix. */
  name: string
  /** The namespace, or `""` when there is none. */
  namespace: string
  /** The attributes, without `xmlns` declarations. */
  attributes: XmlAttribute[]
  children: (XmlElement | string)[]
}

export interface XmlAttribute {
  name: string
  namespace: string
  value: string
}

/** Namespaces by prefix. The default namespace has the prefix `""`. */
type Scope = ReadonlyMap<string, string>

const ROOT_SCOPE: Scope = new Map([
  ["", ""],
  ["xml", "http://www.w3.org/XML/1998/namespace"],
])

const DECLARATION = /^xmlns(?::(?<prefix>.+))?$/v

const splitName = (qualifiedName: string) => {
  const colonIndex = qualifiedName.indexOf(":")
  return { prefix: qualifiedName.slice(0, Math.max(colonIndex, 0)), name: qualifiedName.slice(colonIndex + 1) }
}

const addDeclarations = (node: XML.Node, scope: Scope): Scope => {
  const declarations = Object.entries(node.attributes).flatMap(([name, value]): [string, string][] => {
    const match = DECLARATION.exec(name)
    return match ? [[match.groups?.["prefix"] ?? "", value]] : []
  })
  return declarations.length === 0 ? scope : new Map([...scope, ...declarations])
}

const findNamespace = (prefix: string, scope: Scope): Result<string> =>
  scope.get(prefix) ?? err(`the XML prefix '${prefix}' isn't declared`, undefined)

const resolveAttributes = (node: XML.Node, scope: Scope): Result<XmlAttribute[]> => {
  const attributes: XmlAttribute[] = []
  for (const [qualifiedName, value] of Object.entries(node.attributes)) {
    if (DECLARATION.test(qualifiedName)) continue

    const { prefix, name } = splitName(qualifiedName)
    // The default namespace doesn't apply to attributes.
    const namespace = prefix === "" ? "" : findNamespace(prefix, scope)
    if (isErr(namespace)) return namespace
    attributes.push({ name, namespace, value })
  }
  return attributes
}

const resolveChildren = (node: XML.Node, scope: Scope): Result<XmlElement["children"]> => {
  const children: XmlElement["children"] = []
  for (const child of node.children) {
    const lastChild = children.at(-1)
    if (typeof child === "string" && typeof lastChild === "string") children[children.length - 1] = lastChild + child
    else if (typeof child === "string") children.push(child)
    else if ("name" in child) {
      // oxlint-disable-next-line no-use-before-define - the two functions call each other
      const element = resolveElement(child, scope)
      if (isErr(element)) return element
      children.push(element)
    }
  }
  return children
}

const resolveElement = (node: XML.Node, outerScope: Scope): Result<XmlElement> => {
  const scope = addDeclarations(node, outerScope)
  const { prefix, name } = splitName(node.name)

  const namespace = findNamespace(prefix, scope)
  if (isErr(namespace)) return namespace
  const attributes = resolveAttributes(node, scope)
  if (isErr(attributes)) return attributes
  const children = resolveChildren(node, scope)
  if (isErr(children)) return children

  return { name, namespace, attributes, children }
}

/** Resolves the namespaces of a tree from `XML.parse`. */
export const resolveNamespaces = (node: XML.Node): Result<XmlElement> => resolveElement(node, ROOT_SCOPE)

/** Parses an XML document as it's written, which `XML.stringify` can write back. */
export const parseXmlNode = (source: string | Uint8Array): Result<XML.Node> => {
  const node = attempt(() => XML.parse(source, { compact: false }))
  return isErr(node) ? err("failed to parse the XML", node) : node
}

/** Parses an XML document and resolves its namespaces. */
export const parseXml = (source: string | Uint8Array): Result<XmlElement> => {
  const node = parseXmlNode(source)
  return isErr(node) ? node : resolveNamespaces(node)
}

const isElement = (child: XmlElement | string): child is XmlElement => typeof child !== "string"

/** Finds every element at a path of names below `parent`, all in one namespace. */
export const findElements = (parent: XmlElement, namespace: string, ...path: string[]): XmlElement[] => {
  let elements = [parent]
  for (const name of path) {
    const children = elements.flatMap((element) => element.children.filter(isElement))
    elements = children.filter((child) => child.name === name && child.namespace === namespace)
  }
  return elements
}

/** Finds the first element at a path of names below `parent`, all in one namespace. */
export const findElement = (parent: XmlElement, namespace: string, ...path: string[]): XmlElement | undefined =>
  findElements(parent, namespace, ...path)[0]

/** Returns an element's own text, without its child elements' text. */
export const getText = (element: XmlElement): string =>
  element.children.filter((child) => typeof child === "string").join("")

/** Reads the trimmed text of the first element at a path. An absent or empty one is an error. */
export const readText = (parent: XmlElement, namespace: string, ...path: string[]): Result<string> => {
  const element = findElement(parent, namespace, ...path)
  const text = element ? getText(element).trim() : ""
  return text === "" ? err(`'${path.join("/")}' is missing`, undefined) : text
}

/** Returns an attribute's value. An attribute without a prefix has no namespace. */
export const getAttribute = (element: XmlElement, name: string, namespace = ""): string | undefined =>
  element.attributes.find((attribute) => attribute.name === name && attribute.namespace === namespace)?.value
