import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VRM_EXPRESSIONS,
  resolveVrmExpression,
} from "../src/shared/avatar/vrmMapping";
import { selectEmotionMotion } from "../src/shared/avatar/motionSelection";

const available = new Set([
  "happy",
  "angry",
  "sad",
  "relaxed",
  "surprised",
  "neutral",
  "aa",
]);

test("設定の表情名を優先する", () => {
  assert.equal(resolveVrmExpression("angry", "happy", available), "angry");
});

test("設定名が無い/モデルに無い場合は感情の既定対応", () => {
  assert.equal(resolveVrmExpression("", "happy", available), "happy");
  assert.equal(resolveVrmExpression("missing", "shy", available), "relaxed");
  assert.equal(resolveVrmExpression(null, "thinking", available), "neutral");
});

test("既定対応も無ければ null", () => {
  assert.equal(resolveVrmExpression(null, "shy", new Set(["happy"])), null);
  assert.equal(resolveVrmExpression(null, null, available), null);
});

test("既定対応の一覧", () => {
  assert.deepEqual(DEFAULT_VRM_EXPRESSIONS, {
    happy: "happy",
    angry: "angry",
    sad: "sad",
    surprised: "surprised",
    shy: "relaxed",
    thinking: "neutral",
  });
});

test("同じ感情の連続再生を抑える", () => {
  assert.equal(selectEmotionMotion(null, null), null);
  assert.equal(selectEmotionMotion("happy", null), "happy");
  assert.equal(selectEmotionMotion("happy", "happy"), null);
  assert.equal(selectEmotionMotion("sad", "happy"), "sad");
});
