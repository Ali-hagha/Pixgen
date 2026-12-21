import { z } from "zod";
import { renderAnimationGif, renderAnimationStrip } from "../animation.js";
import {
  blankCel,
  blankFrame,
  checkDuration,
  checkFrame,
  checkLayer,
  checkLayerName,
  checkTags,
  editableDoc,
  frameCount,
  getDoc,
  layerList,
  MAX_FRAME_MS,
  MAX_FRAMES,
  MAX_LAYERS,
  MIN_FRAME_MS,
  shiftTags,
  syncPixels,
  TAG_DIRECTIONS,
  tagSequence,
} from "../doc.js";
import { motionHints } from "../motion.js";
import { cloneCanvas } from "../sprite.js";
import type { CanvasState, TagDirection } from "../types.js";
import type { ToolContext } from "./context.js";
import { ANN, safe } from "./context.js";
import { int, pathArg } from "./schemas.js";

const durationArg = z
  .number()
  .int()
  .min(MIN_FRAME_MS)
  .max(MAX_FRAME_MS)
  .optional()
  .describe("Milliseconds the frame is shown");

/** A one-line summary of frames and tags, e.g. "4 frames (100, 100, 150, 100 ms); tags: walk 0..3". */
export function frameSummary(c: CanvasState): string {
  const doc = getDoc(c);
  const ms = doc.frames.map((f) => f.durationMs);
  const same = ms.every((m) => m === ms[0]);
  let s = `${ms.length} frame(s) (${same ? `${ms[0]} ms each` : `${ms.join(", ")} ms`})`;
  if (doc.layers.length > 1) s += `; layers: ${layerList(c)}`;
  if (doc.tags.length) {
    s += `; tags: ${doc.tags.map((t) => `${t.name} ${t.from}..${t.to}${t.direction === "forward" ? "" : ` ${t.direction}`}`).join(", ")}`;
  }
  return s;
}

/** Frames, layers and animation previews: edit_frames, edit_layers, preview_animation. */
export function registerAnimationTools(ctx: ToolContext): void {
  const { server, ws, saved } = ctx;

  async function change(p: string, fn: (c: CanvasState) => string) {
    const work = cloneCanvas(await ws.loadSprite(p));
    const summary = fn(work);
    if (work.doc) {
      checkTags(work.doc);
      syncPixels(work);
    }
    return saved(p, work, `${summary} Now ${frameSummary(work)}.`);
  }

  server.registerTool(
    "edit_frames",
    {
      description:
        "Animation frames: add (blank), duplicate, delete, move, timing (durationMs; all frames if no frame), tag (name a range of frames), untag. Draw on frames with draw's frame or frames.",
      annotations: ANN.write,
      inputSchema: {
        path: pathArg,
        action: z.enum(["add", "duplicate", "delete", "move", "timing", "tag", "untag"]),
        frame: int().min(0).optional().describe("Frame to act on; add/duplicate insert after it (default: the last)"),
        to: int().min(0).optional().describe("move: new index"),
        count: int().min(1).max(64).optional().default(1),
        durationMs: durationArg,
        tag: z
          .object({
            name: z.string().min(1),
            from: int().min(0).optional(),
            to: int().min(0).optional(),
            direction: z.enum(TAG_DIRECTIONS as [TagDirection, ...TagDirection[]]).optional(),
          })
          .optional(),
      },
    },
    safe(async (a) =>
      change(a.path, (c) => {
        const doc = editableDoc(c);
        const last = doc.frames.length - 1;
        const need = (what: string) => {
          if (a.frame === undefined) throw new Error(`${a.action} needs frame.`);
          checkFrame(c, a.frame);
          return what;
        };
        switch (a.action) {
          case "add":
          case "duplicate": {
            const after = a.frame ?? last;
            checkFrame(c, after);
            if (doc.frames.length + a.count > MAX_FRAMES)
              throw new Error(`A sprite can have at most ${MAX_FRAMES} frames.`);
            if (a.durationMs !== undefined) checkDuration(a.durationMs);
            const src = doc.frames[after]!;
            const made = Array.from({ length: a.count }, () =>
              a.action === "add"
                ? blankFrame(c, a.durationMs ?? src.durationMs)
                : { durationMs: a.durationMs ?? src.durationMs, cels: src.cels.map((g) => g.map((r) => [...r])) }
            );
            doc.frames.splice(after + 1, 0, ...made);
            shiftTags(doc, after + 1, a.count);
            return `${a.action === "add" ? "Added" : `Duplicated frame ${after} as`} ${a.count} frame(s) at ${after + 1}.`;
          }
          case "delete": {
            need("frame");
            if (doc.frames.length === 1) throw new Error("Can't delete the only frame.");
            doc.frames.splice(a.frame!, 1);
            shiftTags(doc, a.frame!, -1);
            return `Deleted frame ${a.frame}.`;
          }
          case "move": {
            need("frame");
            if (a.to === undefined || a.to > last) throw new Error(`move needs to (0..${last}).`);
            const [f] = doc.frames.splice(a.frame!, 1);
            doc.frames.splice(a.to, 0, f!);
            return `Moved frame ${a.frame} to ${a.to} (tags keep their frame numbers).`;
          }
          case "timing": {
            if (a.durationMs === undefined) throw new Error("timing needs durationMs.");
            checkDuration(a.durationMs);
            if (a.frame === undefined) for (const f of doc.frames) f.durationMs = a.durationMs;
            else {
              checkFrame(c, a.frame);
              doc.frames[a.frame]!.durationMs = a.durationMs;
            }
            return `Set ${a.frame === undefined ? "every frame" : `frame ${a.frame}`} to ${a.durationMs} ms.`;
          }
          case "tag": {
            if (!a.tag) throw new Error("tag needs tag: { name, from, to, direction? }.");
            const t = {
              name: a.tag.name.trim(),
              from: a.tag.from ?? 0,
              to: a.tag.to ?? last,
              direction: a.tag.direction ?? "forward",
            };
            doc.tags = [...doc.tags.filter((x) => x.name !== t.name), t].sort((x, y) => x.from - y.from);
            return `Tagged frames ${t.from}..${t.to} as '${t.name}'.`;
          }
          case "untag": {
            const before = doc.tags.length;
            doc.tags = doc.tags.filter((x) => x.name !== a.tag?.name);
            if (doc.tags.length === before) throw new Error(`No tag called '${a.tag?.name ?? ""}'.`);
            return `Removed tag '${a.tag!.name}'.`;
          }
        }
      })
    )
  );

  server.registerTool(
    "edit_layers",
    {
      description:
        "Manage sprite layers in place: add, delete, rename, show, hide, move, or merge (onto the layer below, or flatten all visible when layer is omitted). Reversible with undo; errors on invalid layer index, duplicate name, or deleting the sole layer. Exports flatten visible layers; returns the updated layer summary.",
      annotations: ANN.write,
      inputSchema: {
        path: pathArg,
        action: z.enum(["add", "delete", "rename", "show", "hide", "move", "merge"]).describe("Layer operation"),
        layer: int().min(0).optional().describe("Target layer index (0 = bottom)"),
        name: z.string().min(1).max(64).optional().describe("Layer name (for add or rename)"),
        to: int().min(0).optional().describe("move: new index (0 = bottom)"),
      },
    },
    safe(async (a) =>
      change(a.path, (c) => {
        const doc = editableDoc(c);
        const need = () => {
          if (a.layer === undefined) throw new Error(`${a.action} needs layer (${layerList(c)}).`);
          checkLayer(c, a.layer);
          return a.layer;
        };
        switch (a.action) {
          case "add": {
            if (doc.layers.length >= MAX_LAYERS) throw new Error(`A sprite can have at most ${MAX_LAYERS} layers.`);
            const at = (a.layer ?? doc.layers.length - 1) + 1;
            if (a.layer !== undefined) checkLayer(c, a.layer);
            const name = checkLayerName(a.name ?? `Layer ${doc.layers.length + 1}`, doc.layers);
            doc.layers.splice(at, 0, { name, visible: true });
            for (const f of doc.frames) f.cels.splice(at, 0, blankCel(c));
            return `Added layer ${at} '${name}'.`;
          }
          case "delete": {
            const l = need();
            if (doc.layers.length === 1) throw new Error("Can't delete the only layer.");
            const [gone] = doc.layers.splice(l, 1);
            for (const f of doc.frames) f.cels.splice(l, 1);
            return `Deleted layer '${gone!.name}'.`;
          }
          case "rename": {
            const l = need();
            if (!a.name) throw new Error("rename needs name.");
            doc.layers[l]!.name = checkLayerName(a.name, doc.layers, l);
            return `Renamed layer ${l} to '${doc.layers[l]!.name}'.`;
          }
          case "show":
          case "hide": {
            const l = need();
            doc.layers[l]!.visible = a.action === "show";
            return `${a.action === "show" ? "Showing" : "Hid"} layer '${doc.layers[l]!.name}'.`;
          }
          case "move": {
            const l = need();
            if (a.to === undefined || a.to >= doc.layers.length)
              throw new Error(`move needs to (0..${doc.layers.length - 1}).`);
            const [info] = doc.layers.splice(l, 1);
            doc.layers.splice(a.to, 0, info!);
            for (const f of doc.frames) {
              const [cel] = f.cels.splice(l, 1);
              f.cels.splice(a.to, 0, cel!);
            }
            return `Moved layer '${info!.name}' to ${a.to}.`;
          }
          case "merge": {
            if (a.layer === undefined) {
              // Flatten: every frame becomes its visible layers combined; hidden layers are dropped
              const name = doc.layers.find((l) => l.visible)?.name ?? doc.layers[0]!.name;
              for (const f of doc.frames) {
                const flat = f.cels[0]!.map((r) => r.map(() => 0));
                doc.layers.forEach((info, li) => {
                  if (!info.visible) return;
                  f.cels[li]!.forEach((row, y) => {
                    row.forEach((v, x) => {
                      if (v !== 0) flat[y]![x] = v;
                    });
                  });
                });
                f.cels = [flat];
              }
              const n = doc.layers.length;
              doc.layers = [{ name, visible: true }];
              return `Flattened ${n} layer(s) into '${name}'.`;
            }
            const l = need();
            if (l === 0) throw new Error("Layer 0 is the bottom layer; there's nothing below it to merge onto.");
            for (const f of doc.frames) {
              const top = f.cels[l]!;
              const below = f.cels[l - 1]!;
              top.forEach((row, y) => {
                row.forEach((v, x) => {
                  if (v !== 0) below[y]![x] = v;
                });
              });
              f.cels.splice(l, 1);
            }
            const [gone] = doc.layers.splice(l, 1);
            return `Merged '${gone!.name}' onto '${doc.layers[l - 1]!.name}'.`;
          }
        }
      })
    )
  );

  server.registerTool(
    "preview_animation",
    {
      description:
        "Render an animation strip with every frame (or one tag's frames in play order) side by side and onion-skinning. Returns an inline PNG, a frame summary and motion hints (loop jumps, feet off the ground line, parts that change size or colour); when gifPath is set, also writes/overwrites an animated GIF. Errors on unknown tag.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        tag: z.string().optional().describe("Animation tag name to preview"),
        scale: int().min(1).max(16).optional().default(4).describe("Integer zoom factor"),
        onionSkin: z.boolean().optional().default(true).describe("Ghost previous frame behind each"),
        background: z.string().optional().describe('Hex colour or "checker" (default)'),
        gifPath: z.string().optional().describe("Also write an animated GIF here"),
      },
    },
    safe(async (a) => {
      const c = await ws.loadSprite(a.path);
      let order = Array.from({ length: frameCount(c) }, (_, i) => i);
      if (a.tag) {
        const t = getDoc(c).tags.find((x) => x.name === a.tag);
        if (!t) throw new Error(`No tag called '${a.tag}'. ${frameSummary(c)}.`);
        order = tagSequence(t.from, t.to, t.direction);
      }
      const png = renderAnimationStrip(c, order, { scale: a.scale, onionSkin: a.onionSkin, background: a.background });
      let note = "";
      if (a.gifPath) {
        const bg = a.background && a.background !== "checker" ? a.background : undefined;
        const abs = await ws.writeFile(a.gifPath, renderAnimationGif(c, order, { scale: a.scale, background: bg }));
        note = ` GIF written to ${ws.display(abs)}.`;
      }
      const hints = motionHints(c, { tag: a.tag });
      return {
        content: [
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
          {
            type: "text" as const,
            text: `'${c.name}' ${c.width}x${c.height}, ${frameSummary(c)}. Showing frames ${order.join(", ")}.${note}${hints.length ? `\nMotion hints (leave them if intended):\n${hints.map((h) => `  - ${h}`).join("\n")}` : ""}`,
          },
        ],
      };
    })
  );
}
