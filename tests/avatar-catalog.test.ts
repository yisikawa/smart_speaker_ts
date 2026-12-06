import test from "node:test";
import assert from "node:assert/strict";
import {
  createAvatarModelInfo,
  parseModel3Json,
  toUrlPath,
} from "../src/shared/avatar/modelCatalog";

test("Expressions と Motions を取り出す", () => {
  const meta = parseModel3Json({
    FileReferences: {
      Expressions: [{ Name: "exp_01" }, { Name: "exp_02" }, { Name: "" }],
      Motions: { Idle: [{}], TapBody: [{}] },
    },
  });
  assert.deepEqual(meta, { expressions: ["exp_01", "exp_02"], motions: ["Idle", "TapBody"] });
});

test("壊れた構造は null を返す", () => {
  assert.equal(parseModel3Json(null), null);
  assert.equal(parseModel3Json({}), null);
  assert.equal(parseModel3Json({ FileReferences: {} }), null);
});

test("Windows パスは URL 用に / 区切りへ直す", () => {
  assert.equal(
    toUrlPath("live2d-models\\hiyori\\hiyori.model3.json"),
    "live2d-models/hiyori/hiyori.model3.json"
  );
  const info = createAvatarModelInfo({
    relativePath: "live2d-models\\hiyori\\hiyori.model3.json",
    label: "hiyori",
    kind: "live2d",
    meta: { expressions: ["exp_01"], motions: ["Idle"] },
  });
  assert.equal(info.url, "/live2d-models/hiyori/hiyori.model3.json");
  assert.equal(info.path, "live2d-models/hiyori/hiyori.model3.json");
  assert.equal(info.label, "hiyori");
  assert.equal(info.kind, "live2d");
});

test("VRM の kind を保持する", () => {
  const info = createAvatarModelInfo({
    relativePath: "vroid-models\\sakura.vrm",
    label: "sakura",
    kind: "vrm",
    meta: { expressions: ["happy"], motions: [] },
  });
  assert.equal(info.path, "vroid-models/sakura.vrm");
  assert.equal(info.url, "/vroid-models/sakura.vrm");
  assert.equal(info.kind, "vrm");
});

import * as fs from "node:fs";
import * as path from "node:path";
import { createTempDir } from "./helpers/project";
import { makeVrmGlb } from "./helpers/vrm";
import { listAvatarModels } from "../src/backend/services/avatarCatalog";

test("live2d-models 配下の model3.json を列挙する", () => {
  const temp = createTempDir("sumika-avatar-");
  try {
    const dir = path.join(temp.dir, "live2d-models", "hiyori");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "hiyori.model3.json"),
      JSON.stringify({ FileReferences: { Expressions: [{ Name: "exp_01" }], Motions: { Idle: [{}] } } })
    );
    const models = listAvatarModels(temp.dir);
    assert.equal(models.length, 1);
    assert.equal(models[0].path, "live2d-models/hiyori/hiyori.model3.json");
    assert.equal(models[0].url, "/live2d-models/hiyori/hiyori.model3.json");
    assert.equal(models[0].kind, "live2d");
    assert.deepEqual(models[0].expressions, ["exp_01"]);
    assert.deepEqual(models[0].motions, ["Idle"]);
  } finally {
    temp.cleanup();
  }
});

test("ディレクトリが無ければ空配列", () => {
  const temp = createTempDir("sumika-avatar-");
  try {
    assert.deepEqual(listAvatarModels(temp.dir), []);
  } finally {
    temp.cleanup();
  }
});

test("Moc だけの model3.json も有効なモデルとして扱う（VTube Studio の書き出し）", () => {
  assert.deepEqual(parseModel3Json({ FileReferences: { Moc: "hiyori.moc3" } }), {
    expressions: [],
    motions: [],
  });
});

test("Live2DModels 配下も列挙する", () => {
  const temp = createTempDir("sumika-avatar-");
  try {
    const dir = path.join(temp.dir, "Live2DModels", "hiyori_vts");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "hiyori.model3.json"),
      JSON.stringify({ FileReferences: { Moc: "hiyori.moc3", Textures: ["t.png"] } })
    );
    const models = listAvatarModels(temp.dir);
    assert.equal(models.length, 1);
    assert.equal(models[0].path, "Live2DModels/hiyori_vts/hiyori.model3.json");
    assert.equal(models[0].url, "/Live2DModels/hiyori_vts/hiyori.model3.json");
    assert.deepEqual(models[0].expressions, []);
  } finally {
    temp.cleanup();
  }
});

test("壊れた JSON でも候補として残し、表情は空にする", () => {
  const temp = createTempDir("sumika-avatar-");
  try {
    const dir = path.join(temp.dir, "live2d-models", "broken");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "broken.model3.json"), "{ broken");
    const models = listAvatarModels(temp.dir);
    assert.equal(models.length, 1);
    assert.deepEqual(models[0].expressions, []);
  } finally {
    temp.cleanup();
  }
});

test("vroid-models 配下の VRM を列挙し、メタ情報を使う", () => {
  const temp = createTempDir("sumika-avatar-");
  try {
    const dir = path.join(temp.dir, "vroid-models");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "sakura.vrm"),
      makeVrmGlb({ name: "sakura", expressions: ["happy", "aa"] })
    );
    fs.writeFileSync(path.join(dir, "sakura.vroid"), "not a vrm");
    const models = listAvatarModels(temp.dir);
    assert.equal(models.length, 1);
    assert.equal(models[0].path, "vroid-models/sakura.vrm");
    assert.equal(models[0].url, "/vroid-models/sakura.vrm");
    assert.equal(models[0].kind, "vrm");
    assert.equal(models[0].label, "sakura");
    assert.deepEqual(models[0].expressions, ["happy", "aa"]);
    assert.deepEqual(models[0].motions, []);
  } finally {
    temp.cleanup();
  }
});

test("壊れた VRM でも候補として残し、ファイル名をラベルにする", () => {
  const temp = createTempDir("sumika-avatar-");
  try {
    const dir = path.join(temp.dir, "vroid-models");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "broken.vrm"), "broken");
    const models = listAvatarModels(temp.dir);
    assert.equal(models.length, 1);
    assert.equal(models[0].kind, "vrm");
    assert.equal(models[0].label, "broken");
    assert.deepEqual(models[0].expressions, []);
  } finally {
    temp.cleanup();
  }
});

test("Live2D と VRM を混在させるとラベル順に並ぶ", () => {
  const temp = createTempDir("sumika-avatar-");
  try {
    const live2dDir = path.join(temp.dir, "Live2DModels", "zeta");
    fs.mkdirSync(live2dDir, { recursive: true });
    fs.writeFileSync(
      path.join(live2dDir, "zeta.model3.json"),
      JSON.stringify({ FileReferences: { Moc: "zeta.moc3" } })
    );
    const vrmDir = path.join(temp.dir, "vroid-models");
    fs.mkdirSync(vrmDir, { recursive: true });
    fs.writeFileSync(path.join(vrmDir, "alpha.vrm"), makeVrmGlb({ name: "alpha" }));
    const models = listAvatarModels(temp.dir);
    assert.deepEqual(models.map((model) => model.label), ["alpha", "zeta"]);
    assert.deepEqual(models.map((model) => model.kind), ["vrm", "live2d"]);
  } finally {
    temp.cleanup();
  }
});
