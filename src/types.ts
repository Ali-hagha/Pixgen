export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface CanvasState {
  name: string;
  width: number;
  height: number;
  /** Indexed 2D grid [y][x], where (0, 0) is top-left and 0 is transparent. */
  pixels: number[][];
  /** Hex palette strings; index 0 is always "#00000000". */
  palette: string[];
  /** Palette file this sprite's colours come from (path as given), if any. Export checks against it. */
  paletteProfile?: string;
}

export type PixelTuple = [x: number, y: number, colorIndex: number];

export interface DefoldProjectCheckResult {
  found: boolean;
  projectRoot?: string;
  gameProjectPath?: string;
  minFilter?: string;
  magFilter?: string;
  isNearest: boolean;
  warning?: string;
}

export interface ExportResult {
  pngPath: string;
  atlasPath: string;
  atlasImageResourcePath: string;
  /** False when an atlas that Pixgen didn't write was already there and was kept. */
  atlasWritten: boolean;
  projectCheck: DefoldProjectCheckResult;
  warnings: string[];
}
