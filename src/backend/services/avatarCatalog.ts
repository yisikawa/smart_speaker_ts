import * as fs from "fs";
import * as path from "path";
import {
  AvatarModelInfo,
  createAvatarModelInfo,
  parseModel3Json,
} from "../../shared/avatar/modelCatalog";
import { extractGlbJsonChunk, parseVrmMetadata } from "../../shared/avatar/vrmMetadata";

/**
 * Live2D モデルを置くディレクトリ名（プロジェクトルート直下）。
 * 旧名 `live2d-models` と、VTube Studio の書き出しでよく使う `Live2DModels` の両方を見る。
 */
export const AVATAR_MODEL_DIRS = ["live2d-models", "Live2DModels"] as const;

/** VRM モデルを置くディレクトリ名（プロジェクトルート直下） */
export const VRM_MODEL_DIRS = ["vroid-models"] as const;

/** GLB のヘッダーと JSON チャンクだけを読む（VRM 全体をメモリへ載せない） */
function readVrmMetadata(
  filePath: string
): { name: string; expressions: string[] } | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const header = Buffer.alloc(20);
    if (fs.readSync(fd, header, 0, 20, 0) < 20) {
      return null;
    }
    const jsonLength = header.readUInt32LE(12);
    if (jsonLength <= 0 || jsonLength > 4 * 1024 * 1024) {
      return null;
    }
    const jsonBuffer = Buffer.alloc(jsonLength);
    if (fs.readSync(fd, jsonBuffer, 0, jsonLength, 20) < jsonLength) {
      return null;
    }
    const jsonText = extractGlbJsonChunk(Buffer.concat([header, jsonBuffer]));
    const meta = jsonText ? parseVrmMetadata(jsonText) : null;
    return meta ? { name: meta.name, expressions: meta.expressions } : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
    }
  }
}

/** `vroid-models/*.vrm`（直下のみ）を列挙する */
function listVrmModels(rootDir: string): AvatarModelInfo[] {
  const models: AvatarModelInfo[] = [];
  for (const dirName of VRM_MODEL_DIRS) {
    const baseDir = path.join(rootDir, dirName);
    if (!fs.existsSync(baseDir)) {
      continue;
    }
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".vrm")) {
        continue;
      }
      const full = path.join(baseDir, entry.name);
      const meta = readVrmMetadata(full);
      models.push(
        createAvatarModelInfo({
          relativePath: path.relative(rootDir, full),
          label: meta?.name || path.basename(entry.name, path.extname(entry.name)),
          kind: "vrm",
          meta: { expressions: meta?.expressions ?? [], motions: [] },
        })
      );
    }
  }
  return models;
}

/**
 * `live2d-models/<dir>/*.model3.json` / `Live2DModels/<dir>/*.model3.json` を列挙する
 * （ディレクトリが無ければ空配列）。壊れた JSON でも候補には残す（画面で選べるようにするため）。
 */
function listLive2DModels(rootDir: string): AvatarModelInfo[] {
  const models: AvatarModelInfo[] = [];

  for (const dirName of AVATAR_MODEL_DIRS) {
    const baseDir = path.join(rootDir, dirName);
    if (!fs.existsSync(baseDir)) {
      continue;
    }

    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const dir = path.join(baseDir, entry.name);
      for (const file of fs.readdirSync(dir)) {
        if (!file.toLowerCase().endsWith(".model3.json")) {
          continue;
        }
        const full = path.join(dir, file);
        let meta = { expressions: [] as string[], motions: [] as string[] };
        try {
          meta = parseModel3Json(JSON.parse(fs.readFileSync(full, "utf-8"))) ?? meta;
        } catch {
          // 解析できなくても候補としては返す
        }
        models.push(
          createAvatarModelInfo({
            relativePath: path.relative(rootDir, full),
            label: entry.name,
            kind: "live2d",
            meta,
          })
        );
      }
    }
  }

  return models;
}

/** アバターモデル（Live2D + VRM）を列挙する（ディレクトリが無ければ空配列） */
export function listAvatarModels(rootDir: string): AvatarModelInfo[] {
  return [...listLive2DModels(rootDir), ...listVrmModels(rootDir)].sort(
    (a, b) => a.label.localeCompare(b.label) || a.path.localeCompare(b.path)
  );
}
