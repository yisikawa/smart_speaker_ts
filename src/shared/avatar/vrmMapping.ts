import type { EmotionKey } from "./emotion";

/** 感情キー → VRM の標準表情名。モデルに無い場合は resolveVrmExpression が null を返す */
export const DEFAULT_VRM_EXPRESSIONS: Record<EmotionKey, string> = {
  happy: "happy",
  angry: "angry",
  sad: "sad",
  surprised: "surprised",
  shy: "relaxed",
  thinking: "neutral",
};

/**
 * 表示する表情名を決める。
 * 1. 設定の名前が空でなく、モデルに存在する → それ
 * 2. 感情キーの既定対応がモデルに存在する → それ
 * 3. どちらも無い → null（変えない）
 */
export function resolveVrmExpression(
  configuredName: string | null | undefined,
  emotion: EmotionKey | null | undefined,
  available: ReadonlySet<string>
): string | null {
  const configured = configuredName?.trim();
  if (configured && available.has(configured)) {
    return configured;
  }
  if (emotion) {
    const fallback = DEFAULT_VRM_EXPRESSIONS[emotion];
    if (fallback && available.has(fallback)) {
      return fallback;
    }
  }
  return null;
}
