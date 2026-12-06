import type { EmotionKey } from "./emotion";

/** VRMA として再生するモーション名 */
export type VrmMotionName = "idle" | "wave" | "nod" | "angry" | "cry" | "laugh";

/** `vroid-models/motions/<model>-<name>.vrma` に置くクリップ */
export const VRM_MOTION_NAMES: readonly VrmMotionName[] = [
  "idle",
  "wave",
  "nod",
  "angry",
  "cry",
  "laugh",
];

/**
 * 感情キー → 再生する VRMA クリップ。
 * idle は常時ループし、ここに無い感情では追加のモーションを再生しない。
 */
export const DEFAULT_VRM_EMOTION_CLIPS: Partial<Record<EmotionKey, VrmMotionName>> = {
  happy: "wave",
  angry: "angry",
  sad: "cry",
  surprised: "wave",
  shy: "nod",
  thinking: "nod",
};

/** 感情キーに対応する VRMA クリップ名（無ければ null） */
export function vrmClipForEmotion(
  emotion: EmotionKey | null | undefined
): VrmMotionName | null {
  if (!emotion) {
    return null;
  }
  return DEFAULT_VRM_EMOTION_CLIPS[emotion] ?? null;
}

/**
 * VRM の URL から同じディレクトリの `motions/<model>-<name>.vrma` を組み立てる。
 * 例: `/vroid-models/sakura.vrm` + `idle` → `/vroid-models/motions/sakura-idle.vrma`
 */
export function vrmMotionUrl(modelUrl: string, name: VrmMotionName): string {
  const clean = modelUrl.split("?")[0].split("#")[0];
  const slash = clean.lastIndexOf("/");
  const dir = slash >= 0 ? clean.slice(0, slash + 1) : "";
  const file = slash >= 0 ? clean.slice(slash + 1) : clean;
  const base = file.replace(/\.vrm$/i, "");
  return `${dir}motions/${base}-${name}.vrma`;
}
