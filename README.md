# getbook

[![License](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/@adamhl8/getbook.svg)](https://www.npmjs.com/package/@adamhl8/getbook)

A CLI tool that turns the `.acsm` file of an ebook you bought into a DRM-free epub.

```sh
getbook URLLink.acsm
```

> [!IMPORTANT]
> This is to help you remove DRM from ebooks that you purchased/obtained **legally**. Do not share/redistribute copies unless given explicit permission by the copyright holder(s) to do so.

---

<!-- toc -->

- [Why?](#why)
- [Installation](#installation)
- [Usage](#usage)
  - [If something goes wrong](#if-something-goes-wrong)
  - [Registration](#registration)
- [Limitations](#limitations)
- [Development](#development)
- [Credits](#credits)
- [License](#license)

<!-- tocstop -->

## Why?

Some ebooks are only sold with Adobe's DRM. That means you can't archive them without worrying about losing access, or read them in the app you prefer.

Removing the DRM usually takes Adobe Digital Editions, [calibre](https://calibre-ebook.com), and a calibre plugin, which I wrote about in [How I get DRM-free ebooks](https://adamhl.dev/blog/drm-free-ebooks). getbook replaces all of that with one command.

## Installation

getbook requires [Bun](https://bun.sh) 1.4 or later.

```sh
bun add --global @adamhl8/getbook
```

It's used on macOS, and its tests also run on Linux. It hasn't been tested on Windows.

## Usage

Download your book from the store. For a book with Adobe's DRM, you get a small `.acsm` file instead of the book itself.

- On [eBooks.com](https://www.ebooks.com), the `.acsm` is under "some e-readers" on the book's page.

Then run getbook on that file:

```sh
getbook ~/Downloads/URLLink.acsm
```

The epub is saved next to the `.acsm` and named after the book's title. getbook never overwrites a file, and it leaves the `.acsm` where it is.

### If something goes wrong

Run the same command again. The store gives the same book to the same [registration](#registration), so nothing is lost by retrying.

- An `.acsm` expires, often within hours. If yours has, download a new one from the store.
- If any part of the book is still locked, getbook stops with an error and saves nothing.
- If the book has a smaller problem, like a missing page, getbook prints a warning and still saves it.
- A warning about a store's certificate is common, because many stores let theirs expire.

### Registration

The first time you run getbook, it registers with ByteBooks, which took over this DRM from Adobe. The registration is anonymous and doesn't need an account. It's saved in a single file:

```text
~/.config/getbook/registration.json
```

> [!IMPORTANT]
> Back this file up, and keep it private. Every book you download is tied to it, and the store can refuse to let you download a book again without it.

- To restore a backup, put the file back in the same place.
- If you lose it, ask the store to reset your download.
- The epubs you've already saved don't need it.

## Limitations

getbook only handles epubs with Adobe's DRM. It doesn't support:

- PDFs
- Library loans, or any other book that expires
- Other kinds of DRM, like Kindle's or Readium LCP

## Development

```sh
bun install
bun src/index.ts --help
bunx bask lint
```

[AGENTS.md](https://github.com/adamhl8/getbook/blob/main/AGENTS.md) explains the decisions behind the code, and which versions of the plugins it was ported from.

## Credits

getbook is a port of parts of two calibre plugins:

- [acsm-calibre-plugin](https://github.com/Leseratte10/acsm-calibre-plugin) by Leseratte10, for registering and downloading
- [DeDRM_tools](https://github.com/noDRM/DeDRM_tools) by noDRM, Apprentice Harper, i♥cabbages, and others, for removing the DRM

## License

[GPL-3.0-only](LICENSE), like the plugins it's based on.
