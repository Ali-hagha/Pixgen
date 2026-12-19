import type { CanvasState, PixelTuple } from "../types.js";
import { bevel, dither, dropShadow, outline, type PanelStyle, panel, selOutline } from "./effects.js";
import { clear, ellipse, floodFill, line, pixmap, rect, replaceColor, roundedRect, setPixels } from "./primitives.js";
import { drawText, type FontName, type GradientDirection, gradient } from "./text.js";
import { blitCanvas, mirrorX, mirrorY, shift } from "./transform.js";

/** The draw tool's step list, dispatched to the operations. */

/** One step of a `draw` call. */
export type DrawStep =
  | { op: "pixels"; pixels: PixelTuple[] }
  | { op: "rect"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | {
      op: "rounded_rect";
      x: number;
      y: number;
      width: number;
      height: number;
      radius: number;
      color: number;
      filled?: boolean;
    }
  | { op: "line"; x1: number; y1: number; x2: number; y2: number; color: number }
  | { op: "ellipse"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | { op: "fill"; x: number; y: number; color: number }
  | {
      op: "dither";
      x: number;
      y: number;
      width: number;
      height: number;
      colorA: number;
      colorB: number;
      pattern?: "checker" | "bayer25" | "bayer75";
      onlyNonZero?: boolean;
    }
  | { op: "shift"; dx: number; dy: number; wrap?: boolean }
  | {
      op: "blit";
      src: string;
      x?: number;
      y?: number;
      sx?: number;
      sy?: number;
      width?: number;
      height?: number;
      skipZero?: boolean;
      mapColors?: "index" | "nearest";
    }
  | { op: "mirror_x"; from?: "left" | "right" }
  | { op: "mirror_y"; from?: "top" | "bottom" }
  | { op: "outline"; color: number; corners?: boolean }
  | { op: "sel_outline"; map: Record<string, number>; fallbackColor: number; corners?: boolean }
  | { op: "bevel"; highlight: number; shadow: number; onlyIndex?: number }
  | { op: "drop_shadow"; color: number; dx?: number; dy?: number }
  | ({ op: "panel"; x: number; y: number; width: number; height: number } & PanelStyle)
  | { op: "pixmap"; x?: number; y?: number; rows: string[]; key: Record<string, number> }
  | { op: "text"; x: number; y: number; text: string; color: number; font?: FontName }
  | {
      op: "gradient";
      x: number;
      y: number;
      width: number;
      height: number;
      colors: number[];
      direction?: GradientDirection;
      dither?: boolean;
      onlyNonZero?: boolean;
    }
  | { op: "replace"; from: number; to: number }
  | { op: "clear" };

export function applyStep(c: CanvasState, s: DrawStep, resolvedSources?: Map<string, CanvasState>): number {
  switch (s.op) {
    case "pixels":
      return setPixels(c, s.pixels);
    case "rect":
      return rect(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "rounded_rect":
      return roundedRect(c, s.x, s.y, s.width, s.height, s.radius, s.color, s.filled ?? true);
    case "line":
      return line(c, s.x1, s.y1, s.x2, s.y2, s.color);
    case "ellipse":
      return ellipse(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "fill":
      return floodFill(c, s.x, s.y, s.color);
    case "dither":
      return dither(c, s.x, s.y, s.width, s.height, s.colorA, s.colorB, s.pattern ?? "checker", s.onlyNonZero ?? false);
    case "shift":
      return shift(c, s.dx, s.dy, s.wrap ?? false);
    case "blit": {
      const src = resolvedSources?.get(s.src);
      if (!src) throw new Error(`Blit source '${s.src}' was not preloaded.`);
      return blitCanvas(
        c,
        src,
        s.x ?? 0,
        s.y ?? 0,
        s.sx ?? 0,
        s.sy ?? 0,
        s.width,
        s.height,
        s.skipZero ?? true,
        s.mapColors ?? "index"
      );
    }
    case "mirror_x":
      return mirrorX(c, s.from ?? "left");
    case "mirror_y":
      return mirrorY(c, s.from ?? "top");
    case "outline":
      return outline(c, s.color, s.corners ?? false);
    case "sel_outline":
      return selOutline(c, s.map, s.fallbackColor, s.corners ?? false);
    case "bevel":
      return bevel(c, s.highlight, s.shadow, s.onlyIndex);
    case "drop_shadow":
      return dropShadow(c, s.color, s.dx ?? 0, s.dy ?? 1);
    case "panel":
      return panel(c, s.x, s.y, s.width, s.height, s);
    case "pixmap":
      return pixmap(c, s.x ?? 0, s.y ?? 0, s.rows, s.key);
    case "text":
      return drawText(c, s.x, s.y, s.text, s.color, s.font ?? "3x5");
    case "gradient":
      return gradient(
        c,
        s.x,
        s.y,
        s.width,
        s.height,
        s.colors,
        s.direction ?? "down",
        s.dither ?? true,
        s.onlyNonZero ?? false
      );
    case "replace":
      return replaceColor(c, s.from, s.to);
    case "clear":
      return clear(c);
  }
}
