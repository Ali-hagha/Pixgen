# AI-Agent Pixel Art Studio for Defold — Implementation Plan

## 1. Project Overview & Architecture

**Goal:** Build a lightweight tool that lets AI coding agents (e.g., Claude Code, Cursor, Windsurf) create crisp pixel art on a customizable indexed grid using a customizable color palette, and export ready-to-use assets directly into a **Defold** game project.

### Recommended Tech Stack
* **Runtime:** Node.js with TypeScript (fast startup, great MCP SDK support, easy to bundle a local web UI later). *Python is a viable alternative if you prefer Pillow/FastMCP.*
* **Agent Interface:** **MCP (Model Context Protocol)** server over `stdio`. This lets any AI coding agent call your drawing and export tools natively without copy-pasting code.
* **Image Encoding:** `pngjs` (zero native dependencies, pure JS pixel-buffer to PNG encoding).
* **State Format:** Plain JSON project files (`.pxdef.json`) storing grid dimensions, palette definitions, and indexed pixel arrays.

---

## Phase 1: Core MVP (Basic Pixel Art + Defold Export)
**Objective:** Go from a prompt in your AI coding agent to a working sprite inside a Defold project with minimal complexity.

### Step 1.1: Project & MCP Server Setup
1. Initialize a TypeScript Node.js project (`npm init -y`, `tsconfig.json`).
2. Install core dependencies:
   * `@modelcontextprotocol/sdk` (for exposing tools to AI agents)
   * `pngjs` (for writing raw RGBA buffers to `.png`)
   * `zod` (for validating tool inputs)
3. Create a minimal MCP server entry point (`src/index.ts`) and verify it connects to your AI coding agent of choice.

### Step 1.2: Core Data Model
Keep the initial state simple and strictly indexed (no baked RGB values in the grid):
* **Canvas:** `width` (default `16`, max recommended `32` for MVP), `height`, and a 2D array of palette indices (`number[][]`), initialized to `0`.
* **Palette:** An array of hex strings where index `0` is **always reserved for pure transparency** (`#00000000`).
* **Coordinate System:** Enforce `(0, 0)` at the **top-left** across all internal state and agent tools.

### Step 1.3: Essential Agent Drawing Tools
Expose a small, reliable set of MCP tools designed to prevent LLM spatial drift:
* `create_canvas(name, width, height, palette?)`: Initializes a new grid and optional hex palette.
* `set_palette(colors)`: Replaces or updates the active palette (validating that index `0` remains transparent and rejecting semi-transparent colors to prevent edge halos).
* `set_pixels(pixels)`: Batch-sets individual pixels using `[[x, y, colorIndex], ...]` so the agent doesn't burn tool calls one pixel at a time.
* `fill_rect(x, y, width, height, colorIndex)`: Draws solid rectangles quickly.
* `get_ascii_preview()`: Returns a compact ASCII representation of the grid (using single characters mapped to palette indices) with row/column ruler numbers so the agent can verify alignment before exporting.

### Step 1.4: PNG Renderer & Defold Exporter
Build the export tool `export_to_defold(outputDir, spriteName)`:
1. **PNG Generation:** Convert the indexed grid into an RGBA buffer using the active palette and write `<spriteName>.png` to `outputDir`.
2. **Defold `.atlas` Generation:** Write a plain-text Defold `.atlas` file referencing the PNG:
   ```protobuf
   images {
     image: "/assets/generated/<spriteName>.png"
   }
   margin: 0
   extrude_borders: 2
   inner_padding: 0
   ```
3. **Defold Project Check (One-Time Guardrail):** If a `game.project` file is found in the target directory tree, check whether `default_texture_min_filter` and `default_texture_mag_filter` are set to `nearest`. If not, return a clear warning in the tool response so the sprite doesn't render blurry in Defold.

### Phase 1 Exit Criteria
- [ ] You can prompt an AI agent: *"Create a 16x16 health potion using a 4-color palette and export it to my Defold project."*
- [ ] The agent draws the sprite, verifies it via ASCII preview, and outputs a `.png` and `.atlas`.
- [ ] You can open Defold, attach the `.atlas` to a Sprite component, and see crisp, unblurred pixel art.

---

## Phase 2: Smarter Agent Drawing & Quality Controls
**Objective:** Dramatically improve sprite quality, reduce token usage, and make art styles consistent across an entire game.

### Step 2.1: Symmetry & Drawing Primitives
* Add `mirror_x(sourceSide)` and `mirror_y(sourceSide)` tools so the agent can draw one half of a character, weapon, or ship and mirror it cleanly.
* Add `draw_line(x1, y1, x2, y2, colorIndex)` (Bresenham's algorithm) and `flood_fill(x, y, colorIndex)`.

### Step 2.2: Layer Separation
* Upgrade the data model from a single 2D array to an ordered list of named layers (e.g., `outline`, `base_fill`, `shading`, `highlights`).
* Add `create_layer`, `set_active_layer`, and `flatten_preview` tools.
* Composite layers bottom-to-top during PNG export (skipping index `0` transparent pixels).

### Step 2.3: Semantic Palette Profiles
* Upgrade palette entries from plain hex strings to objects: `{ index, name, role, hex }` (e.g., `1: "outline_dark"`, `2: "body_base"`, `3: "body_shadow"`).
* Add `save_palette_profile(name)` and `load_palette_profile(name)` so multiple sprites in your Defold game share the exact same color language.

### Step 2.4: Automated Cleanup Post-Processors
* `auto_outline(colorIndex)`: Automatically places a 1-pixel border around all non-transparent pixels.
* `remove_orphans()`: Detects and removes isolated single-pixel noise that isn't orthogonally connected to the main silhouette.

### Step 2.5: Context & Token Optimization
* Keep full canvas state strictly on the server.
* Return compact confirmation summaries (e.g., `"Updated 14 pixels on layer 'shading'"`) instead of dumping the full grid after every edit.

---

## Phase 3: Animations, Variants & Tilemaps
**Objective:** Support multi-frame game animations, enemy color variants, and seamless environment tiles.

### Step 3.1: Multi-Frame Canvas & Delta Workflow
* Extend the data model to hold an array of `frames`, each with its own layers.
* Add `clone_frame(sourceIndex, targetIndex)` so the agent builds animations by nudging/editing an existing frame rather than redrawing from scratch (preventing limb/proportion drift).
* Add `shift_layer(dx, dy)` for quick bobbing, breathing, or recoil frames.

### Step 3.2: Defold Animation & Tilesource Export
* Allow tagging frame ranges as named animations with Defold-specific metadata:
  * `id` (e.g., `"idle"`, `"walk"`)
  * `fps` (e.g., `8`)
  * `playback` (`PLAYBACK_LOOP_FORWARD`, `PLAYBACK_ONCE_FORWARD`, `PLAYBACK_LOOP_PINGPONG`)
  * `flip_horizontal` / `flip_vertical`
* Add a **Spritesheet + `.tilesource` Exporter**:
  * Pack all frames into a uniform grid PNG.
  * Generate a Defold `.tilesource` file with `tile_width`, `tile_height`, `extrude_borders: 2`, and the defined `animations` blocks.

### Step 3.3: Indexed Palette Swaps
* Add `export_variants(paletteMap)`: Export multiple PNGs (e.g., `slime_green.png`, `slime_red.png`, `slime_blue.png`) from a single grid file by swapping palette definitions at export time.

### Step 3.4: Seamless Tile Mode
* Add a `wrapMode: boolean` toggle to the canvas so coordinates wrap modulo width/height (`((x % w) + w) % w`).
* Add `get_tiled_preview()` to render a 3×3 tiled ASCII or PNG preview so the agent can verify seamless edges.

---

## Phase 4: Human-in-the-Loop UI & Defold Live Sync
**Objective:** Make manual touch-ups effortless and streamline the live development loop with Defold.

### Step 4.1: Visual Self-Check for Multimodal Agents
* Add `render_preview(scale = 8, showGrid = true, showRulers = true)` which returns an upscaled PNG (base64 or temp file path) so multimodal agents can visually inspect their own proportions and readability.

### Step 4.2: Minimal Local Web Canvas
* Spin up an optional lightweight HTTP + WebSocket server alongside the MCP server (`http://localhost:3456`).
* Render the active canvas at crisp integer scaling (`image-rendering: pixelated`) with:
  * Click-to-paint / right-click-to-erase for quick manual fixes.
  * Palette swatches and layer visibility toggles.
  * Live animation playback preview.
  * Undo/Redo history stack shared between agent actions and manual clicks.

### Step 4.3: Direct Defold Project Sync
* Add a project configuration file (`pxdef.config.json`) pointing to your Defold project root and default asset output folder (e.g., `/assets/sprites/`).
* Add an `auto_export` flag so saving or finishing a tool batch automatically updates the PNG and `.atlas`/`.tilesource` files in-place, allowing Defold to hot-reload the assets immediately.

---

## Appendix: Key Caveats & Guardrails Checklist
Keep these constraints enforced in code throughout all phases:
1. **Spatial Drift:** Avoid asking the agent to output raw 2D text arrays larger than `16x16`. Prefer coordinate batches (`set_pixels`, `fill_rect`) and symmetry tools.
2. **Coordinate Origin:** Always use top-left `(0, 0)` internally; only translate coordinates if generating Defold collision/anchor metadata later.
3. **Edge Halos:** Enforce `index 0 = transparent` and disallow partial alpha values in the palette.
4. **Texture Bleed:** Always default `extrude_borders: 2` in generated `.atlas` and `.tilesource` files.
5. **Blurry Sprites:** Remind or verify `nearest` texture filtering in Defold's `game.project`.