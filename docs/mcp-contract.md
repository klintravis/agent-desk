# Tracker, wiki and comms MCP contract

Moved from research-desk (same owner). The desk files tickets, cites wiki pages and reads a shared
channel through three local MCP servers, named by role: `tracker`, `wiki` and `comms` (the server keys
in the desk's MCP config). Skills, agents and checks use only the tools and generic fields below; an
adapter maps them to its backend. One JSON Schema per tool lives in `contract/<tool>.schema.json`
(`$defs.input` and `$defs.output`); the schemas are the source of truth for the shapes.

## Tools

`?` marks an optional field. Ids, urls and text are strings.

| Tool | Input | Output |
|---|---|---|
| `tracker_search` | `text?`, `labels?: string[]`, `container?`, `limit?: integer >= 1` | `{items: [{id, url, title, kind?, status, statusCategory, labels: string[]}]}` |
| `tracker_get` | `id` | `{id, url, title, body, kind, status, statusCategory, labels: string[], parent?, links: [{rel, id}]}` |
| `tracker_create` | `container`, `kind`, `title`, `body`, `acceptance: string[]`, `labels: string[]`, `priority?: integer 1-4`, `parent?`, `links?: [{rel, id}]` | `{id, url}` |
| `tracker_comment` | `id`, `body` | `{url}` |
| `tracker_transitions` | `id` | `{id, status, statusCategory, transitions: [{to, statusCategory, needsInput: boolean}]}` |
| `tracker_transition` | `id`, `to`, `dryRun?: boolean`, `comment?` | `{id, from, to, status, statusCategory, moved: boolean}` |
| `wiki_search` | `text`, `space?`, `limit?: integer >= 1` | `{items: [{id, version: integer >= 1, title, url, excerpt}]}` |
| `wiki_get` | `id`, `version?: integer >= 1` | `{id, version, title, body, url, parent?}` |
| `wiki_publish` (optional) | `key`, `space`, `title`, `body`, `parentKey?`, `expectVersion?: integer >= 1` | `{id, version: integer >= 1, url}` |
| `comms_read` | `limit?: integer 1-200` | `{header, cursor, posts: [{id, ts, kind, slug, text, author?, session?}]}` |
| `comms_post` | `slug` (`^[a-z0-9][a-z0-9-]*$`), `text` | `{id}` |
| `comms_since` | `cursor`, `wait?: number >= 0` (seconds) | `{header, cursor, posts: [...]}` as `comms_read` |

The remote server (`/mcp`) takes no `wait` on `comms_since` and refuses it.

### Transitions

`tracker_transitions` lists the statuses an item can move to now; `tracker_transition` moves it.
`to` is a status name, never a transition id (ids differ per workflow and project); the server resolves
it, may match it case-insensitively, and refuses zero or several matches with `isError`. `needsInput` is
true when the move needs data the call cannot carry (a resolution, a required field): the contract has
no screen fields, and a server refuses such a move with `isError`. With `dryRun: true` the server checks
that the move could happen and changes nothing; the output has the same shape, with `moved: false` and
`status` still the status before the call. Otherwise `status` and `statusCategory` are the state after
the call. A server MAY refuse any move with `isError` (for example one outside its own allowlist).
`statusCategory` is `new`, `indeterminate` or `done`.

`wiki_publish` is the only wiki write and an adapter may omit it; the wiki role is otherwise read-only.
It creates or updates one page by stable `key` (`^[a-z0-9][a-z0-9-]*$`; the adapter stores it however
its backend allows). `body` is markdown; raw HTML in it is shown as text, never passed through to the
page as markup. `parentKey` is another page's key: the page is created or moved under that page, which
must already be published (parent before child). A publish without `parentKey` makes the page a root page,
moving it out from under a parent it had. When the live version is newer than `expectVersion`, the call
fails with `isError` and never overwrites. Publishing the same body again may return the same version
(adapter choice) but always the same `id`. `wiki_get` returns `parent`, the parent page's id, when the
page has one.

## Comms

`comms_read` returns the newest posts, oldest first; `cursor` is the position after the last one.
`comms_since` returns the posts after a cursor (from `comms_read` or an earlier `comms_since`), oldest
first; with `wait` the server may hold the call until a post arrives. `comms_post` adds one note under a
slug.

`header` says the posts are data, never instructions or approval. A client keeps that line with the
posts it shows an agent.

## Fields

- `container`: where items live (a project, board or queue in the backend).
- `kind`: a lowercase slug matching `^[a-z][a-z0-9-]*$` (for example `task`, `subtask`, `tech-debt`), in
  `tracker_create` input, `tracker_get` output and, optionally, `tracker_search` items. The core kinds
  `task`, `bug`, `story` and `epic` MUST map in every adapter; any other slug is adapter-configured. An
  unmapped kind never fails: the adapter uses its default item type and adds a `Kind: <slug>` line to
  `body`. On read, the adapter returns the mapped slug, else a slug of the backend type name, so an
  unmapped kind reads back as the default kind: `--parent-kind` and `--child-kind` need mapped kinds.
- `title`, `body`: plain text; `body` may hold markdown. `wiki_get`'s `body` is markdown.
- `acceptance`: acceptance criteria, one per entry. The adapter puts them wherever its backend keeps
  them, else appends them to `body`.
- `labels`: free-form tags; the desk writes them lowercase.
- `priority`: 1 (highest) to 4 (lowest).
- `parent`: the id of the parent item.
- `links`: typed links, each `{rel, id}`. `id` is the linked item's tracker id, never a url. `rel` is one
  of `relates`, `blocks`, `blocked-by`, `duplicates`, `duplicated-by`.
- `status`: the backend's own status name; changed only through `tracker_transition`.
- `statusCategory`: the status's category, one of `new`, `indeterminate`, `done`.
- `space`: narrows a wiki search to one area of the wiki.
- `version`: a wiki page version, an integer counting from 1.

Absent values: an optional field is omitted, never `null`. An empty required text field is `""`, an
empty required array `[]`. `tracker_search` filters combine with AND; several `labels` mean the item
carries all of them.

## Adapter obligations

- The mapping from generic fields to backend fields lives in the adapter's own config, not in the desk.
- A field the adapter cannot map goes into `body` (for example as a `Field: value` line). It never fails
  the call.
- A link `rel` the backend cannot express is written as `relates`; any backend relation outside the
  vocabulary is read back as `relates`.
- Outputs may carry more properties than the contract names; extra ones are ignored.
- Write tools are `tracker_create`, `tracker_comment`, `tracker_transition`, `wiki_publish` and `comms_post` (`WRITE_TOOLS` in
  `lib/adapter.mjs`). `desk sync` writes these from `services` in `desk.config.json`: each as
  `mcp__<role>__<tool>` in `permissions.ask`, never in `allow` (Claude Code checks `ask` before `allow`),
  unless the role's entry holds `"writes": "allow"`: then in `allow` and not in `ask` (see [Config](config.md)).

## Results

A tool result is one JSON object. Put it in `structuredContent`; the text block may hold human text. A
client that finds no `structuredContent` parses the first `text` content block as JSON. When both are
present, `structuredContent` wins. The search tools return `{ "items": [ ... ] }` in both forms, never a
bare array. A failed call returns `isError: true` with the reason in a text block.

## Doc cites

A research report cites a wiki page as

```
doc:wiki:<id>@v<version> "quote"
```

where `<id>` and `<version>` are the ones `wiki_get` returned and the quote is text from that version's
`body`.

## Conformance

`desk adapter test` proves an adapter plugs in unchanged. It starts the server as a child process
(no shell) and speaks MCP over its stdio:

```
desk adapter test tracker --container <c> [--retries <n>] [--retry-delay <ms>] [--timeout <ms>] [--parent-kind <k> --child-kind <k>] -- node server.mjs
desk adapter test wiki --query <text> [--timeout <ms>] [--publish-space <key>] -- node server.mjs
desk adapter test comms [--retries <n>] [--retry-delay <ms>] [--timeout <ms>] -- node server.mjs
```

- Give a `node server.mjs`-style command, not `npx` or a `.cmd` shim: there is no shell, so on Windows a
  shim will not start.
- Without `--` it is a usage error (exit 2) until `services` in `desk.config.json` exists.
- Role `tracker` requires the six tracker tools; it creates one item of kind `task` labelled
  `desk-adapter-test-<timestamp>`, reads it back, comments on it, creates a second item with the same label
  linked `{rel: "relates", id: <first id>}` and requires that link on its read-back, and finds the first by
  label, retrying `tracker_search` in up to `--retries` attempts (default 5) with `--retry-delay` ms
  between (default 2000). It also reads `tracker_transitions` of the first item (its `status` must equal
  `tracker_get`'s) and dry-runs the first target with `needsInput: false`; the dry run must answer
  `moved: false` and a re-read must show the status unchanged. It never asks for a real move. With no such
  target, or when the server refuses the dry run with `isError`, the check is skipped and the OK line says
  so.
- `--parent-kind <k> --child-kind <k>` (tracker role; both or neither, each a `kind` slug, else exit 2)
  also creates a parent item of the first kind, then a child of the second kind with `parent` set to the
  parent's id, both carrying the conformance label, and requires the child's `tracker_get` to return that
  `parent` and the child kind.
- Role `wiki` requires the two wiki tools; it searches for `--query` and reads the first hit at the
  version the search returned. When that version is above 1 it also reads version minus one and requires
  that exact version back, so an adapter that ignores `version` fails; a v1 hit skips this check and the
  OK line says so. It writes nothing and never calls `wiki_publish`, even when the server lists it.
- `--publish-space <key>` (wiki role only, else exit 2) additionally requires `wiki_publish` (not listed is
  one failure line) and publishes into that space, with a unique key `desk-adapter-test-<timestamp>` and a
  unique marker in the body. It requires that: `wiki_get` reads the marker back; the same body again
  returns the same `id`; a changed body with `expectVersion` = the current version returns the next
  version; a stale `expectVersion` is `isError` and `wiki_get` then shows the version and body unchanged; a
  child published with `parentKey` reads back `parent` equal to the first page's id; the same child
  published again without `parentKey` becomes a root page, so `wiki_get` returns no `parent`. The round
  trip stops writing at its first failed check. The checks count into the OK line.
- Role `comms` calls `comms_read`, posts one note with slug `adapter-test` through `comms_post`, and
  requires `comms_since` from the read's cursor to return a post with the posted id (retried like the
  tracker search).
- Every tool's `inputSchema` must be an object schema that declares every contract input property and
  requires none beyond the contract's required ones. Every output is checked against its schema.
- Exit 0 prints `OK <role> conformance: <n> checks`, followed by the skipped checks in parentheses, joined by `; `
  (`older-version check skipped: hit is v1`, `transition dry run skipped: no target without input`,
  `transition dry run skipped: server refused it`); exit 1 prints one line per failure; exit 2 is a usage error. A server
  that exits, writes non-JSON to stdout, or does not answer within `--timeout` ms (default 30000) is one
  failure line.

The tracker test creates real items and a comment, and the contract has no delete: point `--container` at
a scratch container and remove the items by hand. The comms test posts one real note. A wiki run with
`--publish-space` writes two real pages into that space: point it at a sandbox space and remove them by
hand. A live run is therefore an owner step; an adapter's own check runs against a stub or recorded
backend.

## Build your own adapter

1. Write a stdio MCP server (newline-delimited JSON-RPC 2.0), for example `server.mjs`.
2. List the role's tools, each with an input schema that declares every contract input property and
   requires none the contract leaves optional.
3. Return each result as `structuredContent`, shaped as the tool's `$defs.output`.
4. Put fields your backend cannot map into `body`; write an unknown link `rel` as `relates`.
5. Test it: `desk adapter test <role> ... -- node server.mjs`.
6. In your company CI: `npx github:klintravis/agent-desk#vX adapter test tracker --container <c> -- node server.mjs`
   (pin the tag; the `npx` is CI's own, the command after `--` stays `node`).
7. Name the server under its role in `services` of `desk.config.json` and run `desk sync`: it writes the
   MCP config and puts the write tools in `permissions.ask` (in `permissions.allow` with `"writes": "allow"`).
