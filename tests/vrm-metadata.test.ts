import test from "node:test";
import assert from "node:assert/strict";
import {
  extractGlbJsonChunk,
  parseVrmMetadata,
} from "../src/shared/avatar/vrmMetadata";
import { makeGlbWithJson, makeVrmGlb } from "./helpers/vrm";

test("GLB の JSON チャンクから VRM メタ情報を取り出す", () => {
  const glb = makeVrmGlb({
    name: "sakura",
    authors: ["YI"],
    expressions: ["happy", "aa"],
  });
  const json = extractGlbJsonChunk(new Uint8Array(glb));
  assert.ok(json);
  assert.deepEqual(parseVrmMetadata(json), {
    specVersion: "1.0",
    name: "sakura",
    authors: ["YI"],
    expressions: ["happy", "aa"],
  });
});

test("preset と custom の表情を重複なく列挙する", () => {
  const glb = makeGlbWithJson(
    JSON.stringify({
      extensions: {
        VRMC_vrm: {
          specVersion: "1.0",
          meta: { name: "x", authors: [] },
          expressions: {
            preset: { happy: {} },
            custom: { happy: {}, shy: {} },
          },
        },
      },
    })
  );
  const json = extractGlbJsonChunk(new Uint8Array(glb));
  assert.ok(json);
  assert.deepEqual(parseVrmMetadata(json)?.expressions, ["happy", "shy"]);
});

test("壊れた GLB は null", () => {
  const glb = makeVrmGlb({ name: "x" });
  const badMagic = Buffer.from(glb);
  badMagic.writeUInt32LE(0, 0);
  assert.equal(extractGlbJsonChunk(new Uint8Array(badMagic)), null);

  const badType = Buffer.from(glb);
  badType.writeUInt32LE(0, 16);
  assert.equal(extractGlbJsonChunk(new Uint8Array(badType)), null);

  assert.equal(extractGlbJsonChunk(new Uint8Array(glb.subarray(0, 24))), null);
});

test("壊れた JSON・VRMC_vrm 無しは null", () => {
  const broken = makeGlbWithJson("{ broken");
  assert.equal(extractGlbJsonChunk(new Uint8Array(broken)), "{ broken");
  assert.equal(parseVrmMetadata("{ broken"), null);
  assert.equal(parseVrmMetadata(JSON.stringify({ extensions: {} })), null);
});
