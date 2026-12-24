# AGENTS.md

## Rules

- **Ask before contacting ByteBooks or a store.** Registering and claiming a book both change things on their servers.
- **Never delete or replace `~/.config/getbook/registration.json`.** Books are tied to it.
- **Never commit or print registration files, keys, or a real `.acsm`.**

## Source projects

getbook is a port of parts of two Calibre plugins. Their source is the best reference for the protocol, and the first place to look when a server changes. Each ported file names the one it came from.

| Project                                                                   | Commit ported                                        |
| ------------------------------------------------------------------------- | ---------------------------------------------------- |
| [acsm-calibre-plugin](https://github.com/Leseratte10/acsm-calibre-plugin) | `b4441b5c7a03f4499254c7c87acef811cd066820`           |
| [DeDRM_tools](https://github.com/noDRM/DeDRM_tools)                       | `b9bad26d4b6efa43efdafd8b060f33ea1d945f36` (v10.0.9) |

- **Port DeDRM from its latest release, even if that's a pre-release.** v10.0.9 is one.
- **Don't base anything on `libgourou`.** At commit `e331b86b`, it still points at Adobe's activation server.
- **The plugin's wiki explains [every error code](https://github.com/Leseratte10/acsm-calibre-plugin/wiki/Adobe-error-codes).**

## Decisions

- **Start over after a failure,** rather than saving progress. The store gives the same book to the same registration, and nothing with keys in it is left behind.
- **Fail when anything in the book is still locked.** This is stricter than DeDRM, which keeps data that doesn't inflate. If a real book fails here, look at it before loosening the rule.
- **Only warn about a publisher's mistakes,** like a package file or a page that isn't valid XML. By then nothing is locked, and many apps open such books anyway.
- **Claim first, and introduce the registration to the store only when it refuses,** whatever the reason, unless another try can't help, like with an expired `.acsm`. It means `registration.json` is never changed after it's created, and there's no list of known stores.
- **Accept a store's certificate when it isn't valid, with a warning.** Many stores have expired ones, and others use plain HTTP. ByteBooks' certificate always has to be valid.
- **Refuse a book that expires before claiming it.** The `.acsm` has `until` or `duration` in `display`. Don't go by `fulfillmentType="loan"`, because a university press used it for a free book that never expires.
- **Leave watermarks alone.** DeDRM also does by default.
- **Don't send the store's `notify` requests.** Claims work without them.
- **Use `node-forge` only to open PKCS#12 files.** Neither Bun nor `node:crypto` can read their old encryption.
- **Use `@zip.js/zip.js` instead of `fflate`.** It checks CRCs, keeps dates, and reads UTF-8 names that aren't marked as such.

## Testing

- **A test that runs the command needs a temp `HOME` with a registration in it.** With an empty one, the command registers with the real ByteBooks.
- **For a real run without buying a book, use [ByteBooks' sample library](https://dtsbytebooks.com/products/digital-edition/sample-library).** Its `.acsm` downloads need no login.
- **Never seen from a real server, only from tests:** the retry with Adobe certificates, a certificate that isn't valid, a `keyType` over 2, obfuscated fonts, and a loan. Suspect these first when a real book fails.
- **A new registration was refused a book that another one had claimed,** with `E_LIC_ALREADY_FULFILLED_BY_ANOTHER_USER`. That was with an `.acsm` that had already been used. It isn't known whether a newly downloaded one gets around this.
- **`oxlint --fix` rewrites an object spread inside `map` to `Object.assign`, which changes the original object.** Build a new object with its properties written out instead.
