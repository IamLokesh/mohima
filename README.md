# Mohima

**Give your imagination a world to live in.**

Mohima is an experimental, local-first 3D worldbuilding engine designed around conversational editing, procedural generation and persistent, structured worlds.

Rather than requiring creators to master traditional 3D modelling workflows, Mohima allows compatible AI agents to operate a 3D environment through the Model Context Protocol (MCP).

Every entity is individually addressable. Entire environments can be created, inspected, modified, exported and revisited without regenerating the world from scratch.

## Showcase — Ravenfall

![Ravenfall Gothic throne hall](showcase/ravenfall-hall.png)

### Granular World Editing

Mohima allows AI operators to target individual entities
and nested components within complex environments.

| Component targeting | Component editing |
| --- | --- |
| ![Statue detail](showcase/statue-edit-01.png) | ![Sword hilt](showcase/statue-edit-02.png) |
| ![Sword blade](showcase/statue-edit-03.png) | ![Individual floor tile](showcase/floor-tile.png) |

*Ravenfall is a historical development showcase. The original
scene and artwork are not bundled with the current alpha.*


Note - Ravenfall is an experimental scene created using Mohima and AI-assisted tools. Its artwork was generated using OpenAI's image generation model. The original scene and artwork are not bundled with this release.

### What makes Mohima different?

- **AI-operable environments:** Compatible AI agents can inspect and manipulate the world through validated commands.
- **Persistent object identity:** Stable UIDs allow precise, individual and group-level modifications.
- **Data-driven geometry:** Reusable procedural assets are represented as structured data rather than application-specific rendering code.
- **Visual feedback:** Vision-capable agents can inspect rendered scenes and refine their work.
- **Portable worlds:** Environments can be exported as self-contained JSON documents.
- **Local-first architecture:** No mandatory cloud backend, subscription or proprietary AI provider.

Mohima is currently an experimental alpha and an exploration of more accessible approaches to 3D worldbuilding. It is not intended to replace mature professional modelling software.

## Quick start

Use Node.js 24, pnpm 12.29.0 and a WebGL2 browser. Run these commands from the repository root with the pinned package manager available on your PATH.

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm dev
```

Open [the editor](http://127.0.0.1:5173/). The default scene contains a table and a basket of apples. Click an apple, change its color and undo. Select the basket and use **Select group** to include its descendants. Use **Export** for a portable copy. The [table sample](http://127.0.0.1:5173/?scene=tavern) opens separately. Saving it can replace the current browser save.

| Input | Action |
| --- | --- |
| Left drag / right drag / wheel | Orbit / look around / zoom |
| W A S D / Q E / Shift | Fly / descend or ascend / move faster |
| F / Home | Frame selection / show terrain overview |
| Ctrl or Cmd + click | Toggle selection |
| Ctrl or Cmd + Shift + click | Pick an individual component |
| Alt + click | Move up the selection hierarchy |

### Development commands

| Command | Purpose |
| --- | --- |
| `pnpm check` | Run lint, tests, strict TypeScript checking and the production build |
| `pnpm test` | Run the Node-based Vitest suites once |
| `pnpm build` | Type-check and generate `apps/web/dist/` |
| `pnpm --filter @world/web exec vite preview` | Serve the built editor on loopback, normally port 4173 |

The Vite development port is strict. Stop another process using 5173 before starting the editor. Use a fresh browser profile for experiments. Browser saves are scoped to the origin, including the port.

## Architecture

```mermaid
flowchart LR
  subgraph Local["Local development only"]
    Client["MCP client"] <-->|"stdio JSON-RPC"| Operator["operator.ts"]
    Operator <-->|"loopback HTTP"| Bridge["bridge.ts · Vite"]
  end
  subgraph Browser["Browser"]
    Bridge <-->|"Vite WebSocket"| UI["main.tsx · editor"]
    UI <-->|"actions and snapshots"| Live["live.ts · session and selection"]
    Live <-->|"validated commands"| Core["core · world and undo"]
    Live -->|"snapshot"| Scene["Scene.tsx · React Three Fiber"]
    Scene --> Render["Three.js · batches, terrain, cinema"]
    Render --> View["WebGL2 viewport"]
    Live <-->|"camera requests and JPEGs"| Capture["capture.ts"]
    Capture --> Render
    UI <-->|"save and load"| Storage["localStorage / IndexedDB"]
    UI <-->|"import and export"| File["Portable JSON"]
  end
```

The UI and operator use the same session. The operator holds no replica. Core validates immutable candidates before publishing changes. Rendering, browser persistence and binary file conversion stay in the web adapter. Selection, camera state and undo history are transient.

### Repository map

| Path | Responsibility |
| --- | --- |
| `packages/core/src/index.ts`, `schema.ts` | World validation, commands, history and shared input schemas |
| `packages/core/src/assets.ts`, `definitions.ts`, `resources.ts` | Built-ins, reusable components, mesh and image budgets |
| `packages/core/src/geography.ts`, `landscape.ts`, `roads.ts` | Terrain sampling, seeded placement and roads |
| `apps/web/src/main.tsx`, `live.ts`, `operations.ts` | Interface, session dispatch and MCP tool definitions |
| `apps/web/src/Scene.tsx`, `batches.ts`, `geometry.ts`, `surfaces.ts` | Scene assembly, instancing, geometry and materials |
| `apps/web/src/terrain.ts`, `cinema.ts`, `capture.ts` | Terrain detail, post-processing and visual feedback |
| `apps/web/src/gltf.ts`, `artwork.ts`, `storage.ts` | Asset import, decoding and browser persistence |
| `apps/web/operator.ts`, `apps/web/bridge.ts`, `codex-world` | Stdio adapter, development bridge and optional Codex launcher |
| `fixtures/`, `vitest.config.ts` | Synthetic regression inputs and discovery of `*.check.ts` suites |

The internal names `@world/core`, `@world/web`, existing storage keys and operator identifiers are retained for compatibility.

## MCP integration

1. Start `pnpm dev` and keep exactly one editor tab open.
2. Configure a local stdio MCP client. For a client that accepts an `mcpServers` map, replace the absolute path below. Alternatively, run `./codex-world` with a separately configured Codex CLI.
3. Use the client's tool discovery to inspect the current argument schemas. Keep server stdout reserved for JSON-RPC.

```json
{
  "mcpServers": {
    "mohima": {
      "command": "node",
      "args": ["--experimental-strip-types", "/absolute/path/to/mohima/apps/web/operator.ts"]
    }
  }
}
```

The operator sends requests to `127.0.0.1:5173/__world_operator`. For a custom development port, match the Vite port with `WORLD_STUDIO_PORT` in the operator process. The bridge rejects browser-origin requests, ambiguous sessions and invalid inputs. It trusts local processes. Do not expose it through a public proxy.

### Example editing loop

Call `get_editor_context` with `{}` to read revisions. Call `query_entities` with `{"kind":"apple"}` and choose an entity UID. Pass the most recent world revision and UID to `update_entities` using the following argument shape.

```json
{
  "revision": "<current revision>",
  "uids": ["<apple UID>"],
  "changes": { "color": "#79a64c" }
}
```

Inspect the image from `capture_view` with `{}`. To reverse the edit, call `undo` with the revision returned by the write. Use `selectionRevision` for selection-dependent requests. After a stale revision, timeout or disconnect, inspect the world again before retrying. An edit may already have committed.

Use `define_asset` and `instantiate_asset` for reusable models. Use `update_component` for shared edits and `update_instance_component` for a local override. `execute_batch` validates 1–64 ordered operations as one undoable edit. `preview_landscape` evaluates a site without committing it. `render_diagnostics` reports resource budgets and the latest viewport statistics.

## Data model

- **Document.** Version 3 stores entities and definitions, with optional terrain, environment, binary resources and budgets. Import validates before replacement. Older supported formats are migrated in memory.
- **Entities.** One room is the root. Persistent UIDs identify entities. A parent UID establishes the transform hierarchy. Coordinates are Y-up, distances use metres and rotations use XYZ Euler radians. Dimensions resize the asset. Scale affects descendants too.
- **Assets.** A definition has an ID, dimensions, materials and components. Components may contain geometry, group children or reference another definition. Nested paths use slash-separated component IDs. An instance can override a part without modifying other instances.
- **Resources.** Portable documents embed packed triangles and RGBA pixels as base64. Materials can reference these resources for color, normal, scalar and emission maps. Import supports a static subset of GLB and self-contained glTF, plus PNG and JPEG.
- **Terrain.** A seeded height field combines regions and local brush edits. Generated buildings, vegetation and roads remain editable entities. Terrain edits do not automatically reposition existing objects.
- **Persistence.** Save writes small documents to localStorage and larger ones to IndexedDB with a pointer. Load replaces the live session. Export includes embedded content and excludes history. Keep backups before opening older documents.

## Extending Mohima

1. **World behavior.** Define the input in `schema.ts`, implement an immutable operation in core and inject ID generation for deterministic tests. Cover successful edits, rejection, undo and round-trip persistence.
2. **MCP tools.** Add discovery and argument handling in `operations.ts`. Dispatch through `live.ts`. Reuse core validation and revision guards. Update the operator discovery test when the tool list changes.
3. **Geometry or materials.** Extend the core schema and resource costing first. Add the renderer in `geometry.ts` or `surfaces.ts`. Verify bounds, picking, instance overrides, capture behavior and disposal.
4. **Formats.** Keep file decoding in the web adapter. Check size and structure before allocating resources. Document schema migrations and retain fixtures for existing saves.

See [contribution policy](CONTRIBUTING.md) before preparing changes for upstream.

## Current limitations

One active editor tab per bridge. No collaborative synchronization, hosted backend or integrated model provider. The history retains 50 effective edits. Documents support up to 6,000 entities. Default resource ceilings include 16 MiB of binary data, 4,194,304 image pixels and 750,000 stored triangle units. Base64 increases file size. Browser quotas and GPU memory vary. MCP image captures have a 640-pixel long-side limit. Imported models do not support external URLs, animation or skinning. The alpha excludes historical showcase assets.

## Roadmap

Proposed work, without committed dates, includes clearer import diagnostics, better large-world performance measurements and additional migration fixtures. A contributor licensing agreement is a prerequisite for merging external code. No separate commercial license is offered in this release.

## License

Copyright © 2026 Lokesh Patil. Mohima’s project-owned code is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`), without warranty. Third-party material retains its own terms. See [browser notices](apps/web/public/THIRD_PARTY_NOTICES.txt), [test-tool notices](TEST_TOOL_NOTICES.md), [SBOM](SBOM.cdx.json) and [provenance](PROVENANCE.md). Keep applicable notices with distributions. Before hosting a modified network-interactive version, review section 13 and provide users a prominent way to obtain the corresponding source.
