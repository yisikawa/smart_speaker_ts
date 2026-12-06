import test from "node:test";
import assert from "node:assert/strict";
import { computeVrmFraming } from "../src/shared/avatar/vrmFraming";

const base = {
  modelHeight: 1.7,
  viewportWidth: 800,
  viewportHeight: 600,
  fovDeg: 30,
  heightRatio: 0.92,
  scale: 1,
  offsetX: 0.5,
  offsetY: 0.5,
};

test("中央・中央ならモデルは原点", () => {
  const framing = computeVrmFraming(base);
  assert.ok(Math.abs(framing.visibleHeight - 1.7 / 0.92) < 1e-9);
  assert.ok(
    Math.abs(
      framing.distance - framing.visibleHeight / (2 * Math.tan(Math.PI / 12))
    ) < 1e-9
  );
  assert.equal(framing.modelX, 0);
  assert.ok(Math.abs(framing.modelY) < 1e-9);
});

test("offsetX / offsetY でモデル中心が動く", () => {
  const framing = computeVrmFraming({ ...base, offsetX: 0.25, offsetY: 0.85 });
  const visibleWidth = framing.visibleHeight * (800 / 600);
  assert.ok(Math.abs(framing.modelX - (0.25 - 0.5) * visibleWidth) < 1e-9);
  assert.ok(framing.modelY < 0);
});

test("scale で距離が変わる", () => {
  const normal = computeVrmFraming(base);
  const zoomed = computeVrmFraming({ ...base, scale: 2 });
  assert.ok(zoomed.distance < normal.distance);
});

test("不正な値はクランプする", () => {
  const framing = computeVrmFraming({
    ...base,
    scale: 0,
    modelHeight: 0,
    viewportWidth: 0,
    viewportHeight: 0,
  });
  assert.ok(Number.isFinite(framing.distance));
  assert.ok(framing.distance > 0);
});
