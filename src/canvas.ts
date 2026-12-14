import { DEFAULT_PALETTE, validatePalette } from "./palette.js";
import type { CanvasState, PixelTuple } from "./types.js";

const ASCII_SYMBOLS =
  ".123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export const MAX_CANVAS_SIZE = 128;

export class PixelStudioState {
  private canvas: CanvasState | null = null;

  getCanvas(): CanvasState {
    if (!this.canvas) {
      throw new Error(
        "No active canvas. Call create_canvas first to initialize a sprite."
      );
    }
    return this.canvas;
  }

  createCanvas(
    name: string,
    width = 16,
    height = 16,
    palette?: string[]
  ): CanvasState {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error("Canvas name must be a non-empty string.");
    }
    if (!Number.isInteger(width) || width < 1 || width > MAX_CANVAS_SIZE) {
      throw new Error(
        `Canvas width must be an integer between 1 and ${MAX_CANVAS_SIZE}, got ${width}.`
      );
    }
    if (!Number.isInteger(height) || height < 1 || height > MAX_CANVAS_SIZE) {
      throw new Error(
        `Canvas height must be an integer between 1 and ${MAX_CANVAS_SIZE}, got ${height}.`
      );
    }

    const validatedPalette = palette
      ? validatePalette(palette)
      : [...DEFAULT_PALETTE];

    const pixels: number[][] = Array.from({ length: height }, () =>
      Array<number>(width).fill(0)
    );

    this.canvas = {
      name: trimmedName,
      width,
      height,
      pixels,
      palette: validatedPalette,
    };

    return this.canvas;
  }

  setPalette(colors: string[]): { palette: string[]; clearedPixels: number } {
    const canvas = this.getCanvas();
    const validated = validatePalette(colors);

    let clearedPixels = 0;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        if (canvas.pixels[y][x] >= validated.length) {
          canvas.pixels[y][x] = 0;
          clearedPixels++;
        }
      }
    }

    canvas.palette = validated;
    return { palette: validated, clearedPixels };
  }

  setPixels(pixels: PixelTuple[]): { updatedCount: number } {
    const canvas = this.getCanvas();
    if (!Array.isArray(pixels) || pixels.length === 0) {
      throw new Error("pixels must be a non-empty array of [x, y, colorIndex].");
    }

    // Validate all coordinates and color indices before mutating state
    for (let i = 0; i < pixels.length; i++) {
      const [x, y, colorIndex] = pixels[i];
      this.assertValidCoord(canvas, x, y);
      this.assertValidColorIndex(canvas, colorIndex);
    }

    for (const [x, y, colorIndex] of pixels) {
      canvas.pixels[y][x] = colorIndex;
    }

    return { updatedCount: pixels.length };
  }

  fillRect(
    x: number,
    y: number,
    width: number,
    height: number,
    colorIndex: number
  ): { updatedCount: number } {
    const canvas = this.getCanvas();

    if (!Number.isInteger(width) || width < 1) {
      throw new Error(`Rectangle width must be an integer >= 1, got ${width}.`);
    }
    if (!Number.isInteger(height) || height < 1) {
      throw new Error(
        `Rectangle height must be an integer >= 1, got ${height}.`
      );
    }

    this.assertValidCoord(canvas, x, y);
    this.assertValidCoord(canvas, x + width - 1, y + height - 1);
    this.assertValidColorIndex(canvas, colorIndex);

    for (let row = y; row < y + height; row++) {
      for (let col = x; col < x + width; col++) {
        canvas.pixels[row][col] = colorIndex;
      }
    }

    return { updatedCount: width * height };
  }

  getAsciiPreview(): string {
    const canvas = this.getCanvas();
    const { width, height, pixels, palette, name } = canvas;

    const lines: string[] = [];
    lines.push(`Canvas: ${name} (${width}x${height})`);

    const rowLabelWidth = Math.max(2, String(height - 1).length);
    const rulerIndent = " ".repeat(rowLabelWidth + 2);

    if (width > 10) {
      const tens = Array.from({ length: width }, (_, x) =>
        Math.floor(x / 10)
      ).join("");
      lines.push(`${rulerIndent}${tens}`);
    }
    const units = Array.from({ length: width }, (_, x) => x % 10).join("");
    lines.push(`${rulerIndent}${units}`);

    for (let y = 0; y < height; y++) {
      const rowLabel = String(y).padStart(rowLabelWidth, "0");
      const rowChars = pixels[y]
        .map((idx) => this.indexToAscii(idx))
        .join("");
      lines.push(`${rowLabel}: ${rowChars}`);
    }

    lines.push("");
    lines.push("Palette:");
    for (let i = 0; i < palette.length; i++) {
      const sym = this.indexToAscii(i);
      const label = i === 0 ? `${palette[i]} (transparent)` : palette[i];
      lines.push(`  ${sym} = [${i}] ${label}`);
    }

    return lines.join("\n");
  }

  private indexToAscii(index: number): string {
    if (index < ASCII_SYMBOLS.length) {
      return ASCII_SYMBOLS[index];
    }
    return "?";
  }

  private assertValidCoord(canvas: CanvasState, x: number, y: number): void {
    if (!Number.isInteger(x) || x < 0 || x >= canvas.width) {
      throw new Error(
        `x coordinate ${x} out of bounds [0, ${canvas.width - 1}].`
      );
    }
    if (!Number.isInteger(y) || y < 0 || y >= canvas.height) {
      throw new Error(
        `y coordinate ${y} out of bounds [0, ${canvas.height - 1}].`
      );
    }
  }

  private assertValidColorIndex(canvas: CanvasState, colorIndex: number): void {
    if (
      !Number.isInteger(colorIndex) ||
      colorIndex < 0 ||
      colorIndex >= canvas.palette.length
    ) {
      throw new Error(
        `colorIndex ${colorIndex} out of bounds [0, ${canvas.palette.length - 1}].`
      );
    }
  }
}
