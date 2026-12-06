import type { AvatarConfigPayload } from "../../shared/protocol";
import type { EmotionKey } from "../../shared/avatar/emotion";
import { Live2DRenderer } from "./Live2DRenderer";
import { NullRenderer } from "./NullRenderer";
import { SpriteRenderer } from "./SpriteRenderer";
import { VrmRenderer } from "./VrmRenderer";
import type { AvatarRenderer, AvatarRendererName } from "./types";

export type { AvatarRendererName } from "./types";

/**
 * 設定に応じてレンダラを選ぶ。
 * VRM / Live2D はランタイムとモデルが揃っているときだけ使い、
 * 失敗したら CSS 立ち絵（sprite）へフォールバックする。
 *
 * 連続切替で古いマウントが残らないよう、世代番号で新しいマウントだけを採用する。
 */
export class AvatarStage {
  private renderer: AvatarRenderer = new NullRenderer();
  private generation = 0;

  async mount(container: HTMLElement, config: AvatarConfigPayload): Promise<AvatarRendererName> {
    this.destroy();
    const generation = this.generation;
    if (!config.enabled) {
      return "none";
    }

    if (config.renderer === "vrm" && config.modelUrl) {
      const vrm = new VrmRenderer();
      try {
        await vrm.mount(container, config);
        if (generation !== this.generation) {
          vrm.destroy();
          return this.renderer.name;
        }
        this.renderer = vrm;
        return "vrm";
      } catch (error) {
        console.warn("[Avatar] VRM を表示できないため CSS 立ち絵に切り替えます", error);
        vrm.destroy();
        if (generation !== this.generation) {
          return this.renderer.name;
        }
      }
    }

    if (config.renderer === "live2d" && config.modelUrl) {
      const live2d = new Live2DRenderer();
      try {
        await live2d.mount(container, config);
        if (generation !== this.generation) {
          live2d.destroy();
          return this.renderer.name;
        }
        this.renderer = live2d;
        return "live2d";
      } catch (error) {
        console.warn("[Avatar] Live2D を表示できないため CSS 立ち絵に切り替えます", error);
        live2d.destroy();
        if (generation !== this.generation) {
          return this.renderer.name;
        }
      }
    }

    const sprite = new SpriteRenderer();
    await sprite.mount(container, config);
    if (generation !== this.generation) {
      sprite.destroy();
      return this.renderer.name;
    }
    this.renderer = sprite;
    return "sprite";
  }

  setMouth(level: number): void {
    this.renderer.setMouth(level);
  }

  setExpression(name: string | null, emotion?: EmotionKey | null): void {
    this.renderer.setExpression(name, emotion);
  }

  playMotion(group: string | null, emotion?: EmotionKey | null): void {
    this.renderer.playMotion(group, emotion);
  }

  playMotionClip(name: string): void {
    this.renderer.playMotionClip?.(name);
  }

  destroy(): void {
    this.generation += 1;
    this.renderer.destroy();
    this.renderer = new NullRenderer();
  }
}
