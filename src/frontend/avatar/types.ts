import type { AvatarConfigPayload } from "../../shared/protocol";
import type { EmotionKey } from "../../shared/avatar/emotion";

/** アバター描画の種類（Live2D / VRM / CSS 立ち絵 / 無効） */
export type AvatarRendererName = "live2d" | "vrm" | "sprite" | "none";

/** アバター描画の抽象 */
export interface AvatarRenderer {
  readonly name: AvatarRendererName;
  mount(container: HTMLElement, config: AvatarConfigPayload): Promise<void>;
  /** 口の開き 0..1 */
  setMouth(level: number): void;
  /** name は設定で解決済みの表情名。emotion は VRM の既定対応に使う */
  setExpression(name: string | null, emotion?: EmotionKey | null): void;
  /** group は Live2D 用。emotion は VRM の感情モーション用 */
  playMotion(group: string | null, emotion?: EmotionKey | null): void;
  /** メニューから VRM のモーションを直接再生する（任意） */
  playMotionClip?(name: string): void;
  destroy(): void;
}
