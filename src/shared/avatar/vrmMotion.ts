import type { EmotionKey } from "./emotion";

/** 1 軸ぶんの回転オフセット（ラジアン） */
export interface AxisOffset {
  x?: number;
  y?: number;
  z?: number;
}

/** 正規化ヒューマノイドボーンへの回転オフセット */
export interface VrmPoseOffset {
  neck?: AxisOffset;
  head?: AxisOffset;
  spine?: AxisOffset;
  chest?: AxisOffset;
  hips?: AxisOffset;
}

export interface VrmGesture {
  durationMs: number;
  /** 経過時間に対するオフセット。開始と終了は 0 に収束する */
  sample(elapsedMs: number): VrmPoseOffset;
}

const BLINK_DURATION_MS = 120;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function easeInOutSine(t: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

function gesture(
  durationMs: number,
  sampleAt: (t: number) => VrmPoseOffset
): VrmGesture {
  return {
    durationMs,
    sample: (elapsedMs) => sampleAt(easeInOutSine(clamp01(elapsedMs / durationMs))),
  };
}

/**
 * 感情ごとの手続きモーション。
 * 角度は控えめにし、Live2D のモーション名（M01 等）には依存しない。
 */
export const VRM_GESTURES: Partial<Record<EmotionKey, VrmGesture>> = {
  happy: gesture(800, (t) => ({
    neck: { x: 0.1 * Math.sin(t * Math.PI * 4) * Math.sin(Math.PI * t) },
  })),
  angry: gesture(900, (t) => ({
    neck: { y: 0.15 * Math.sin(t * Math.PI * 4) * Math.sin(Math.PI * t) },
  })),
  sad: gesture(1400, (t) => ({
    neck: { x: 0.12 * Math.sin(Math.PI * t) },
  })),
  surprised: gesture(500, (t) => ({
    neck: { x: -0.1 * Math.sin(Math.PI * t) },
    chest: { x: -0.04 * Math.sin(Math.PI * t) },
  })),
  shy: gesture(1000, (t) => ({
    neck: {
      z: 0.12 * Math.sin(Math.PI * t),
      x: 0.06 * Math.sin(Math.PI * t),
    },
  })),
  thinking: gesture(1200, (t) => ({
    neck: {
      z: 0.1 * Math.sin(Math.PI * t),
      x: -0.06 * Math.sin(Math.PI * t),
    },
  })),
};

/** 呼吸（胸）と体重移動（腰）の常時アニメーション */
export function sampleVrmIdle(elapsedMs: number): VrmPoseOffset {
  const t = elapsedMs / 1000;
  return {
    chest: { x: Math.sin(t * 1.4) * 0.006 },
    hips: { z: Math.sin(t * 0.4) * 0.008 },
  };
}

/** まばたきの閉じ具合（0..1）。durationMs は 1 回の閉じ→開きの時間 */
export function sampleVrmBlink(elapsedMs: number, durationMs = BLINK_DURATION_MS): number {
  const duration = durationMs > 0 ? durationMs : BLINK_DURATION_MS;
  return Math.sin(Math.PI * clamp01(elapsedMs / duration));
}
