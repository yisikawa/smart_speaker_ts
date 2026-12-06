/** VRM（glTF / GLB）のメタ情報を読む純粋ロジック */

export interface VrmMetadata {
  /** VRMC_vrm の specVersion（例 "1.0"） */
  specVersion: string;
  /** VRMC_vrm.meta.name（無ければ空文字） */
  name: string;
  /** VRMC_vrm.meta.authors */
  authors: string[];
  /** preset + custom の表情名 */
  expressions: string[];
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const JSON_CHUNK_TYPE = 0x4e4f534a; // "JSON"

/** GLB のバイト列から先頭の JSON チャンクを UTF-8 文字列として取り出す */
export function extractGlbJsonChunk(bytes: Uint8Array): string | null {
  if (bytes.length < 20) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    return null;
  }
  if (view.getUint32(4, true) !== GLB_VERSION) {
    return null;
  }
  if (view.getUint32(16, true) !== JSON_CHUNK_TYPE) {
    return null;
  }
  const chunkLength = view.getUint32(12, true);
  if (chunkLength === 0 || 20 + chunkLength > bytes.length) {
    return null;
  }
  const chunk = bytes.subarray(20, 20 + chunkLength);
  const text = new TextDecoder().decode(chunk).replace(/\0+$/g, "").trim();
  return text || null;
}

/** JSON チャンクから VRM 1.0 のメタ情報を取り出す（VRM 0.x・不正なら null） */
export function parseVrmMetadata(jsonText: string): VrmMetadata | null {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText) as unknown;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const extensions = (raw as { extensions?: unknown }).extensions;
  if (!extensions || typeof extensions !== "object") {
    return null;
  }
  const vrm = (extensions as Record<string, unknown>).VRMC_vrm;
  if (!vrm || typeof vrm !== "object") {
    return null;
  }

  const vrmObj = vrm as {
    specVersion?: unknown;
    meta?: unknown;
    expressions?: unknown;
  };
  const meta =
    vrmObj.meta && typeof vrmObj.meta === "object"
      ? (vrmObj.meta as Record<string, unknown>)
      : {};
  const expressionsObj =
    vrmObj.expressions && typeof vrmObj.expressions === "object"
      ? (vrmObj.expressions as {
          preset?: Record<string, unknown>;
          custom?: Record<string, unknown>;
        })
      : {};
  const names = [
    ...Object.keys(expressionsObj.preset ?? {}),
    ...Object.keys(expressionsObj.custom ?? {}),
  ];

  return {
    specVersion: typeof vrmObj.specVersion === "string" ? vrmObj.specVersion : "",
    name: typeof meta.name === "string" ? meta.name : "",
    authors: Array.isArray(meta.authors)
      ? meta.authors.filter((author): author is string => typeof author === "string")
      : [],
    expressions: [...new Set(names)],
  };
}
