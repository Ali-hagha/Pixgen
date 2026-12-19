export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export type Slice9Insets = [left: number, top: number, right: number, bottom: number];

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
  /** Optional 9-slice insets [left, top, right, bottom] in native sprite pixels for Defold GUI panels/buttons. */
  slice9?: Slice9Insets;
  /**
   * Frames, layers and animation tags (pxdef version 2). When present, `pixels` is frame 0 with the visible layers
   * flattened, kept in sync by src/doc.ts; edit cels through that module, never `pixels`.
   */
  doc?: SpriteDoc;
  /** Set on tilesets: the sprite is a grid of tiles, row by row (pxdef version 2). */
  tileset?: TilesetInfo;
}

export type TerrainType = "blob47" | "edge16" | "corner16";

export interface TilesetInfo {
  tileWidth: number;
  tileHeight: number;
  /** Autotile terrain made by generate_autotile: which neighbours each tile expects. */
  terrain?: {
    type: TerrainType;
    name: string;
    /**
     * One mask per tile, in Tiled's wang order: bit 0 top, 1 top-right, 2 right, 3 bottom-right, 4 bottom,
     * 5 bottom-left, 6 left, 7 top-left. A set bit means terrain there.
     */
    masks: number[];
  };
}

export interface LayerInfo {
  name: string;
  visible: boolean;
}

export type TagDirection = "forward" | "reverse" | "pingpong";

export interface AnimationTag {
  name: string;
  /** First and last frame, inclusive. */
  from: number;
  to: number;
  direction: TagDirection;
}

export interface FrameData {
  durationMs: number;
  /** One grid per layer, bottom layer first. */
  cels: number[][][];
}

export interface SpriteDoc {
  layers: LayerInfo[];
  frames: FrameData[];
  tags: AnimationTag[];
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
