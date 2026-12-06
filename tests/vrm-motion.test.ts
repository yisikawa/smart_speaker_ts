import test from "node:test";
import assert from "node:assert/strict";
import {
  sampleVrmBlink,
  sampleVrmIdle,
  VRM_GESTURES,
} from "../src/shared/avatar/vrmMotion";
import type { EmotionKey } from "../src/shared/avatar/emotion";

const emotions: EmotionKey[] = [
  "happy",
  "angry",
  "sad",
  "surprised",
  "shy",
  "thinking",
];

test("すべての感情にジェスチャーがある", () => {
  for (const emotion of emotions) {
    const gesture = VRM_GESTURES[emotion];
    assert.ok(gesture, emotion);
    assert.ok(gesture.durationMs > 0, emotion);
  }
});

test("ジェスチャーは開始と終了で 0 に戻る", () => {
  for (const emotion of emotions) {
    const gesture = VRM_GESTURES[emotion]!;
    for (const elapsed of [0, gesture.durationMs]) {
      const pose = gesture.sample(elapsed);
      for (const part of [pose.neck, pose.head, pose.spine, pose.chest, pose.hips]) {
        assert.ok(Math.abs(part?.x ?? 0) < 1e-6, `${emotion} x`);
        assert.ok(Math.abs(part?.y ?? 0) < 1e-6, `${emotion} y`);
        assert.ok(Math.abs(part?.z ?? 0) < 1e-6, `${emotion} z`);
      }
    }
  }
});

test("ジェスチャーの角度は控えめ（0.2 rad 以下）", () => {
  for (const emotion of emotions) {
    const gesture = VRM_GESTURES[emotion]!;
    for (let elapsed = 0; elapsed <= gesture.durationMs; elapsed += gesture.durationMs / 20) {
      const pose = gesture.sample(elapsed);
      for (const part of [pose.neck, pose.head, pose.spine, pose.chest, pose.hips]) {
        assert.ok(Math.abs(part?.x ?? 0) <= 0.2, `${emotion} x`);
        assert.ok(Math.abs(part?.y ?? 0) <= 0.2, `${emotion} y`);
        assert.ok(Math.abs(part?.z ?? 0) <= 0.2, `${emotion} z`);
      }
    }
  }
});

test("呼吸と体重移動は 0 から始まり時間で変化する", () => {
  assert.equal(sampleVrmIdle(0).chest?.x, 0);
  assert.equal(sampleVrmIdle(0).hips?.z, 0);
  assert.notEqual(sampleVrmIdle(1000).chest?.x, 0);
  assert.notEqual(sampleVrmIdle(1000).hips?.z, 0);
});

test("まばたきは 0→1→0", () => {
  assert.equal(sampleVrmBlink(0), 0);
  assert.ok(Math.abs(sampleVrmBlink(60) - 1) < 1e-9);
  assert.ok(Math.abs(sampleVrmBlink(120)) < 1e-9);
});
