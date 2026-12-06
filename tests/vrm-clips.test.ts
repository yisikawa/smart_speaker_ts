import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VRM_EMOTION_CLIPS,
  VRM_MOTION_NAMES,
  vrmClipForEmotion,
  vrmMotionUrl,
} from "../src/shared/avatar/vrmClips";

test("感情キーから VRMA クリップを選ぶ", () => {
  assert.equal(vrmClipForEmotion("happy"), "wave");
  assert.equal(vrmClipForEmotion("angry"), "angry");
  assert.equal(vrmClipForEmotion("sad"), "cry");
  assert.equal(vrmClipForEmotion("surprised"), "wave");
  assert.equal(vrmClipForEmotion("shy"), "nod");
  assert.equal(vrmClipForEmotion("thinking"), "nod");
  assert.equal(vrmClipForEmotion(null), null);
  assert.equal(vrmClipForEmotion(undefined), null);
});

test("VRM の URL から motions/<model>-<name>.vrma を組み立てる", () => {
  assert.equal(
    vrmMotionUrl("/vroid-models/sakura.vrm", "idle"),
    "/vroid-models/motions/sakura-idle.vrma"
  );
  assert.equal(
    vrmMotionUrl("https://localhost:3000/vroid-models/sakura.vrm?x=1", "wave"),
    "https://localhost:3000/vroid-models/motions/sakura-wave.vrma"
  );
  assert.equal(vrmMotionUrl("sakura.vrm", "nod"), "motions/sakura-nod.vrma");
});

test("モーション一覧は idle / wave / nod を含む", () => {
  assert.deepEqual([...VRM_MOTION_NAMES], ["idle", "wave", "nod", "angry", "cry", "laugh"]);
  assert.equal(DEFAULT_VRM_EMOTION_CLIPS.happy, "wave");
});
