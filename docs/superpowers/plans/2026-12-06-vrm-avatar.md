# VRM アバター統合 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** VRM 1.0 モデル（`vroid-models/sakura.vrm`）を既存の Live2D アバターと併存する `vrm` レンダラとして追加し、口パク・表情・手続きモーション・まばたき/呼吸を動かす。

**Architecture:** `AvatarRenderer` 抽象に `VrmRenderer` を追加し、three.js + `@pixiv/three-vrm` を `vrm.js` の別バンドルとして遅延ロードする。バックエンドは `vroid-models/*.vrm` をカタログへ加え、既存の `avatar.model_path` と `avatar_config` 配信で切り替える。設定キーは増やさない。

**Tech Stack:** TypeScript / Node.js 24 / Express / esbuild / three@0.187.0 / @types/three@0.187.0 / @pixiv/three-vrm@3.6.1 / node:test

## Global Constraints

- `src/backend/config/schema.ts` と `config/settings.default.toml` を変更しない（新規設定キーなし）。
- 既存の Live2D 経路を壊さない。VRM の読み込み失敗時は sprite（CSS 立ち絵）へフォールバックする。
- コメント・UI 文言・ログは日本語で書く。
- 依存は `three@0.187.0` / `@types/three@0.187.0` / `@pixiv/three-vrm@3.6.1` に固定する（`--save-exact`）。
  `three` は型定義を同梱しないため `@types/three` が必要。
- `three` を `app.js` に含めない。`vrm.js` は VRM を選んだときだけ遅延ロードする。
- `vroid-models/` と `vroid/` は gitignore する。VRM 本体はリポジトリへコミットしない。
- 作業後に `npm run verify`（typecheck → test → build）を実行する。
- コミットは Conventional Commits（日本語の説明）とし、末尾に `Co-Authored-By: Claude Code <noreply@anthropic.com>` を付ける。
- ブランチは `develop` のまま作業する。
- テストは `node:test`。タイムアウトは `--test-timeout=30000`（`npm test` が付与する）。

---

### Task 1: 共有型に AvatarModelKind / VRM レンダラ種別を追加

**Files:**
- Modify: `src/shared/avatar/modelCatalog.ts`
- Modify: `src/shared/protocol.ts`
- Modify: `src/backend/services/avatarCatalog.ts`
- Test: `tests/avatar-catalog.test.ts`
- Test: `tests/avatar-payload.test.ts`

**Interfaces:**
- Consumes: なし
- Produces:
  - `export type AvatarModelKind = "live2d" | "vrm"`
  - `AvatarModelInfo.kind: AvatarModelKind`
  - `createAvatarModelInfo(options: { relativePath: string; label: string; kind: AvatarModelKind; meta: { expressions: string[]; motions: string[] } }): AvatarModelInfo`
  - `AvatarConfigPayload.renderer: "live2d" | "vrm" | "sprite" | "none"`

- [ ] **Step 1: 失敗するテストを書く**

`tests/avatar-catalog.test.ts` の `createAvatarModelInfo` 呼び出しに `kind: "live2d"` を追加し、`kind` を検証する。

```ts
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
```

`tests/avatar-payload.test.ts` のすべての `AvatarModelInfo` リテラルに `kind: "live2d"` を追加する。

```ts
const model: AvatarModelInfo = {
  path: "live2d-models/hiyori/hiyori.model3.json",
  url: "/live2d-models/hiyori/hiyori.model3.json",
  label: "hiyori",
  kind: "live2d",
  expressions: ["exp_01"],
  motions: ["Idle"],
};
```

```ts
  const models: AvatarModelInfo[] = [
    {
      path: "Live2DModels/hiyori_vts/hiyori.model3.json",
      url: "/Live2DModels/hiyori_vts/hiyori.model3.json",
      label: "hiyori_vts",
      kind: "live2d",
      expressions: [],
      motions: [],
    },
  ];
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run typecheck
npm run pretest
```

Expected: `kind` が `AvatarModelInfo` に無い、`createAvatarModelInfo` の引数に `kind` が無い、という型エラーで FAIL。

- [ ] **Step 3: 最小限の実装を書く**

`src/shared/avatar/modelCatalog.ts`:

```ts
/**
 * Live2D モデル（model3.json）の解析と URL 化（純粋ロジック）。
 * ファイル走査は `src/backend/services/avatarCatalog.ts` が担う。
 */

/** アバターモデルの形式 */
export type AvatarModelKind = "live2d" | "vrm";

export interface AvatarModelInfo {
  /** プロジェクトルート基準のパス（`/` 区切り） */
  path: string;
  /** ブラウザから取得する URL */
  url: string;
  /** 表示名（VRM は meta.name、無ければファイル名） */
  label: string;
  /** モデルの形式（Live2D / VRM） */
  kind: AvatarModelKind;
  /** モデルの表情名 */
  expressions: string[];
  /** モーションのグループ名 */
  motions: string[];
}

/** Windows の `\` を `/` に直し、先頭の `/` を落とす */
export function toUrlPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

/** model3.json から表情名とモーショングループ名を取り出す（不正なら null） */
export function parseModel3Json(raw: unknown): { expressions: string[]; motions: string[] } | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const refs = (raw as { FileReferences?: unknown }).FileReferences;
  if (!refs || typeof refs !== "object") {
    return null;
  }
  const { Expressions, Motions, Moc } = refs as {
    Expressions?: unknown;
    Motions?: unknown;
    Moc?: unknown;
  };
  const expressions = Array.isArray(Expressions)
    ? Expressions.map((entry) =>
        entry && typeof entry === "object" ? (entry as { Name?: unknown }).Name : undefined
      ).filter((name): name is string => typeof name === "string" && name.length > 0)
    : [];
  const motions =
    Motions && typeof Motions === "object" ? Object.keys(Motions as Record<string, unknown>) : [];

  // Moc だけでも有効なモデル（VTube Studio の書き出しは Expressions / Motions を持たないことがある）。
  // どれも無い model3.json は「使えるモデル」とみなさない。
  const hasMoc = typeof Moc === "string" && Moc.length > 0;
  if (!hasMoc && expressions.length === 0 && motions.length === 0) {
    return null;
  }
  return { expressions, motions };
}

/** 表示用のモデル情報を組み立てる */
export function createAvatarModelInfo(options: {
  relativePath: string;
  label: string;
  kind: AvatarModelKind;
  meta: { expressions: string[]; motions: string[] };
}): AvatarModelInfo {
  const path = toUrlPath(options.relativePath);
  return {
    path,
    url: `/${path}`,
    label: options.label,
    kind: options.kind,
    expressions: options.meta.expressions,
    motions: options.meta.motions,
  };
}
```

`src/shared/protocol.ts` の `AvatarConfigPayload.renderer` を変更する。

```ts
export interface AvatarConfigPayload {
  enabled: boolean;
  renderer: "live2d" | "vrm" | "sprite" | "none";
  /** ブラウザから取得する model3.json または VRM の URL（無ければ空文字） */
  modelUrl: string;
  // 既存フィールドは変更なし
}
```

`src/backend/services/avatarCatalog.ts` の `createAvatarModelInfo` 呼び出しに `kind: "live2d"` を追加する。

```ts
        models.push(
          createAvatarModelInfo({
            relativePath: path.relative(rootDir, full),
            label: entry.name,
            kind: "live2d",
            meta,
          })
        );
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run typecheck
npm run pretest
node --test --test-timeout=30000 dist-test/tests/avatar-catalog.test.js dist-test/tests/avatar-payload.test.js
```

Expected: PASS（typecheck は無出力、テストはすべて ok）。

- [ ] **Step 5: コミットする**

```powershell
git add src/shared/avatar/modelCatalog.ts src/shared/protocol.ts src/backend/services/avatarCatalog.ts tests/avatar-catalog.test.ts tests/avatar-payload.test.ts
git commit -m "feat(avatar): アバターモデルに kind と vrm レンダラ種別を追加" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: VRM メタデータ解析（GLB の JSON チャンク）

**Files:**
- Create: `src/shared/avatar/vrmMetadata.ts`
- Create: `tests/helpers/vrm.ts`
- Test: `tests/vrm-metadata.test.ts`

**Interfaces:**
- Consumes: なし
- Produces:
  - `interface VrmMetadata { specVersion: string; name: string; authors: string[]; expressions: string[] }`
  - `extractGlbJsonChunk(bytes: Uint8Array): string | null`
  - `parseVrmMetadata(jsonText: string): VrmMetadata | null`
  - `makeGlbWithJson(json: string): Buffer`（テスト用）
  - `makeVrmGlb(options?: { name?: string; authors?: string[]; expressions?: string[]; specVersion?: string }): Buffer`（テスト用）

- [ ] **Step 1: テスト用ヘルパーと失敗するテストを書く**

`tests/helpers/vrm.ts`:

```ts
/** テスト用の最小 GLB（JSON チャンクのみ）を作る */

export interface VrmGlbOptions {
  name?: string;
  authors?: string[];
  expressions?: string[];
  specVersion?: string;
}

export function makeGlbWithJson(json: string): Buffer {
  const jsonBytes = Buffer.from(json, "utf-8");
  const padded = Buffer.alloc(Math.ceil(jsonBytes.length / 4) * 4, 0x20);
  jsonBytes.copy(padded);

  const header = Buffer.alloc(20);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + padded.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);

  return Buffer.concat([header, padded]);
}

export function makeVrmGlb(options: VrmGlbOptions = {}): Buffer {
  return makeGlbWithJson(
    JSON.stringify({
      extensions: {
        VRMC_vrm: {
          specVersion: options.specVersion ?? "1.0",
          meta: {
            name: options.name ?? "",
            authors: options.authors ?? [],
          },
          expressions: {
            preset: Object.fromEntries(
              (options.expressions ?? []).map((name) => [name, {}])
            ),
          },
        },
      },
    })
  );
}
```

`tests/vrm-metadata.test.ts`:

```ts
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
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-metadata.test.js
```

Expected: FAIL（`vrmMetadata` が見つからない、または `makeVrmGlb` が無い）。

- [ ] **Step 3: 最小限の実装を書く**

`src/shared/avatar/vrmMetadata.ts`:

```ts
/** VRM（glTF / GLB）のメタ情報を読む純粋ロジック */

export interface VrmMetadata {
  /** VRMC_vrm の specVersion（例 "1.0"） */
  specVersion: string;
  /** VRMC_vrm.meta.name（無ければ空文字） */
  name: string;
  /** VRMC_vrm.meta.authors */
  authors: string[];
  /** preset + custom の表情名 */
  expressions: string[];
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const JSON_CHUNK_TYPE = 0x4e4f534a; // "JSON"

/** GLB のバイト列から先頭の JSON チャンクを UTF-8 文字列として取り出す */
export function extractGlbJsonChunk(bytes: Uint8Array): string | null {
  if (bytes.length < 20) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    return null;
  }
  if (view.getUint32(4, true) !== GLB_VERSION) {
    return null;
  }
  if (view.getUint32(16, true) !== JSON_CHUNK_TYPE) {
    return null;
  }
  const chunkLength = view.getUint32(12, true);
  if (chunkLength === 0 || 20 + chunkLength > bytes.length) {
    return null;
  }
  const chunk = bytes.subarray(20, 20 + chunkLength);
  const text = new TextDecoder().decode(chunk).replace(/\0+$/g, "").trim();
  return text || null;
}

/** JSON チャンクから VRM 1.0 のメタ情報を取り出す（VRM 0.x・不正なら null） */
export function parseVrmMetadata(jsonText: string): VrmMetadata | null {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText) as unknown;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const extensions = (raw as { extensions?: unknown }).extensions;
  if (!extensions || typeof extensions !== "object") {
    return null;
  }
  const vrm = (extensions as Record<string, unknown>).VRMC_vrm;
  if (!vrm || typeof vrm !== "object") {
    return null;
  }

  const vrmObj = vrm as {
    specVersion?: unknown;
    meta?: unknown;
    expressions?: unknown;
  };
  const meta =
    vrmObj.meta && typeof vrmObj.meta === "object"
      ? (vrmObj.meta as Record<string, unknown>)
      : {};
  const expressionsObj =
    vrmObj.expressions && typeof vrmObj.expressions === "object"
      ? (vrmObj.expressions as {
          preset?: Record<string, unknown>;
          custom?: Record<string, unknown>;
        })
      : {};
  const names = [
    ...Object.keys(expressionsObj.preset ?? {}),
    ...Object.keys(expressionsObj.custom ?? {}),
  ];

  return {
    specVersion: typeof vrmObj.specVersion === "string" ? vrmObj.specVersion : "",
    name: typeof meta.name === "string" ? meta.name : "",
    authors: Array.isArray(meta.authors)
      ? meta.authors.filter((author): author is string => typeof author === "string")
      : [],
    expressions: [...new Set(names)],
  };
}
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-metadata.test.js
```

Expected: PASS（4 tests）。

- [ ] **Step 5: コミットする**

```powershell
git add src/shared/avatar/vrmMetadata.ts tests/helpers/vrm.ts tests/vrm-metadata.test.ts
git commit -m "feat(avatar): VRM メタデータの解析を追加" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 表情マッピングと感情モーション選択

**Files:**
- Create: `src/shared/avatar/vrmMapping.ts`
- Modify: `src/shared/avatar/motionSelection.ts`
- Test: `tests/vrm-mapping.test.ts`

**Interfaces:**
- Consumes: `EmotionKey`（`src/shared/avatar/emotion.ts`）
- Produces:
  - `DEFAULT_VRM_EXPRESSIONS: Record<EmotionKey, string>`
  - `resolveVrmExpression(configuredName: string | null | undefined, emotion: EmotionKey | null | undefined, available: ReadonlySet<string>): string | null`
  - `selectEmotionMotion(emotion: EmotionKey | null | undefined, current: EmotionKey | null): EmotionKey | null`

- [ ] **Step 1: 失敗するテストを書く**

`tests/vrm-mapping.test.ts`:

```ts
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
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-mapping.test.js
```

Expected: FAIL（`vrmMapping` / `selectEmotionMotion` が見つからない）。

- [ ] **Step 3: 最小限の実装を書く**

`src/shared/avatar/vrmMapping.ts`:

```ts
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
```

`src/shared/avatar/motionSelection.ts` の末尾に追加する。

```ts
/**
 * VRM 用: 同じ感情の連続再生を抑える。
 * emotion が無い、または前回と同じなら null（再生しない）。
 */
export function selectEmotionMotion(
  emotion: EmotionKey | null | undefined,
  current: EmotionKey | null
): EmotionKey | null {
  if (!emotion || emotion === current) {
    return null;
  }
  return emotion;
}
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-mapping.test.js
```

Expected: PASS（5 tests）。

- [ ] **Step 5: コミットする**

```powershell
git add src/shared/avatar/vrmMapping.ts src/shared/avatar/motionSelection.ts tests/vrm-mapping.test.ts
git commit -m "feat(avatar): VRM の表情マッピングと感情モーション選択を追加" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 手続きモーション・まばたき・呼吸

**Files:**
- Create: `src/shared/avatar/vrmMotion.ts`
- Test: `tests/vrm-motion.test.ts`

**Interfaces:**
- Consumes: `EmotionKey`
- Produces:
  - `interface AxisOffset { x?: number; y?: number; z?: number }`
  - `interface VrmPoseOffset { neck?: AxisOffset; head?: AxisOffset; spine?: AxisOffset; chest?: AxisOffset; hips?: AxisOffset }`
  - `interface VrmGesture { durationMs: number; sample(elapsedMs: number): VrmPoseOffset }`
  - `VRM_GESTURES: Partial<Record<EmotionKey, VrmGesture>>`
  - `sampleVrmIdle(elapsedMs: number): VrmPoseOffset`
  - `sampleVrmBlink(elapsedMs: number, durationMs?: number): number`

- [ ] **Step 1: 失敗するテストを書く**

`tests/vrm-motion.test.ts`:

```ts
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
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-motion.test.js
```

Expected: FAIL（`vrmMotion` が見つからない）。

- [ ] **Step 3: 最小限の実装を書く**

`src/shared/avatar/vrmMotion.ts`:

```ts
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
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-motion.test.js
```

Expected: PASS（5 tests）。

- [ ] **Step 5: コミットする**

```powershell
git add src/shared/avatar/vrmMotion.ts tests/vrm-motion.test.ts
git commit -m "feat(avatar): VRM の手続きモーション・まばたき・呼吸を追加" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: VRM のフレーミング計算

**Files:**
- Create: `src/shared/avatar/vrmFraming.ts`
- Test: `tests/vrm-framing.test.ts`

**Interfaces:**
- Consumes: なし
- Produces:
  - `interface VrmFramingInput { modelHeight; viewportWidth; viewportHeight; fovDeg; heightRatio; scale; offsetX; offsetY }`
  - `interface VrmFraming { distance: number; modelX: number; modelY: number; visibleHeight: number }`
  - `computeVrmFraming(input: VrmFramingInput): VrmFraming`

- [ ] **Step 1: 失敗するテストを書く**

`tests/vrm-framing.test.ts`:

```ts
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
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-framing.test.js
```

Expected: FAIL（`vrmFraming` が見つからない）。

- [ ] **Step 3: 最小限の実装を書く**

`src/shared/avatar/vrmFraming.ts`:

```ts
/** VRM のカメラ配置を決める純粋ロジック */

export interface VrmFramingInput {
  /** モデルのバウンディングボックスの高さ（ワールド単位） */
  modelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** 垂直画角（度） */
  fovDeg: number;
  /** ステージ高さに対するモデルの高さ（例 0.92） */
  heightRatio: number;
  /** avatar.scale */
  scale: number;
  /** モデル中心の画面 x（0..1） */
  offsetX: number;
  /** モデル中心の画面 y（0..1） */
  offsetY: number;
}

export interface VrmFraming {
  /** カメラ z（モデル中心は原点、カメラは (0, 0, distance)） */
  distance: number;
  /** モデル中心のワールド x */
  modelX: number;
  /** モデル中心のワールド y */
  modelY: number;
  /** モデル中心の z=0 平面での見える高さ */
  visibleHeight: number;
}

export function computeVrmFraming(input: VrmFramingInput): VrmFraming {
  const modelHeight = input.modelHeight > 0 ? input.modelHeight : 1;
  const scale = input.scale > 0 ? input.scale : 1;
  const heightRatio = input.heightRatio > 0 ? input.heightRatio : 0.92;
  const viewportWidth = input.viewportWidth > 0 ? input.viewportWidth : 1;
  const viewportHeight = input.viewportHeight > 0 ? input.viewportHeight : 1;

  const visibleHeight = modelHeight / (heightRatio * scale);
  const distance =
    visibleHeight / (2 * Math.tan((input.fovDeg * Math.PI) / 360));
  const visibleWidth = visibleHeight * (viewportWidth / viewportHeight);

  return {
    distance,
    modelX: (input.offsetX - 0.5) * visibleWidth,
    modelY: (0.5 - input.offsetY) * visibleHeight,
    visibleHeight,
  };
}
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/vrm-framing.test.js
```

Expected: PASS（4 tests）。

- [ ] **Step 5: コミットする**

```powershell
git add src/shared/avatar/vrmFraming.ts tests/vrm-framing.test.ts
git commit -m "feat(avatar): VRM のフレーミング計算を追加" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: バックエンドの VRM カタログ・配信・ペイロード・API

**Files:**
- Modify: `src/backend/services/avatarCatalog.ts`
- Modify: `src/backend/server/avatarPayload.ts`
- Modify: `src/backend/server/AppServer.ts`
- Modify: `src/backend/server/ApiRouter.ts`
- Test: `tests/avatar-catalog.test.ts`
- Test: `tests/avatar-payload.test.ts`
- Test: `tests/api-models-avatar-rvc.test.ts`
- Test: `tests/app-server.test.ts`

**Interfaces:**
- Consumes: `AvatarModelKind`, `createAvatarModelInfo`, `extractGlbJsonChunk`, `parseVrmMetadata`
- Produces:
  - `export const VRM_MODEL_DIRS = ["vroid-models"] as const`
  - `listAvatarModels(rootDir)` が VRM を含む（`kind: "vrm"`）
  - `buildAvatarPayload()` が VRM 選択時に `renderer: "vrm"` を返す
  - `AppServer` が `/vroid-models` を静的配信する
  - `PUT /api/models/avatar` が VRM パスを受理する

- [ ] **Step 1: 失敗するテストを書く**

`tests/avatar-catalog.test.ts` の先頭に import を追加する。

```ts
import { makeVrmGlb } from "./helpers/vrm";
```

既存の Live2D 列挙テストに `kind` の検証を追加する。

```ts
    assert.equal(models[0].kind, "live2d");
```

VRM のテストを追加する。

```ts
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
```

`tests/avatar-payload.test.ts` に VRM のテストを追加する。

```ts
test("VRM モデルは vrm レンダラになる", () => {
  const vrm: AvatarModelInfo = {
    path: "vroid-models/sakura.vrm",
    url: "/vroid-models/sakura.vrm",
    label: "sakura",
    kind: "vrm",
    expressions: ["happy"],
    motions: [],
  };
  const payload = buildAvatarPayload(
    { ...DEFAULT_CONFIG.avatar, model_path: vrm.path },
    [vrm]
  );
  assert.equal(payload.renderer, "vrm");
  assert.equal(payload.modelUrl, "/vroid-models/sakura.vrm");
});
```

`tests/api-models-avatar-rvc.test.ts` に import を追加する。

```ts
import { makeVrmGlb } from "./helpers/vrm";
```

`seedModels()` に VRM を追加する。

```ts
  const vrmDir = path.join(project.rootDir, "vroid-models");
  fs.mkdirSync(vrmDir, { recursive: true });
  fs.writeFileSync(
    path.join(vrmDir, "sakura.vrm"),
    makeVrmGlb({ name: "sakura", expressions: ["happy"] })
  );
```

`GET /api/models` の期待値を更新する。

```ts
    assert.deepEqual(
      body.avatar.models.map((model) => model.path),
      ["vroid-models/sakura.vrm", "Live2DModels/test/test.model3.json"]
    );
```

VRM の PUT テストを追加する。

```ts
test("PUT /api/models/avatar は VRM も保存できる", async () => {
  const project = createTempProject();
  seedModels(project);
  const api = await createApi(project);
  try {
    const ok = await putJson(api.base, "/models/avatar", {
      enabled: true,
      modelPath: "vroid-models/sakura.vrm",
    });
    assert.equal(ok.status, 200);
    assert.equal(project.config.getAvatar().model_path, "vroid-models/sakura.vrm");
    assert.equal(project.config.getAvatar().enabled, true);

    const ng = await putJson(api.base, "/models/avatar", {
      enabled: true,
      modelPath: "vroid-models/nope.vrm",
    });
    assert.equal(ng.status, 400);
    assert.equal(project.config.getAvatar().model_path, "vroid-models/sakura.vrm");
  } finally {
    await api.close();
    project.cleanup();
  }
});
```

`tests/app-server.test.ts` に import を追加する。

```ts
import { makeVrmGlb } from "./helpers/vrm";
```

VRM の `avatar_config` テストを追加する。

```ts
test("VRM 設定の変更は renderer=vrm の avatar_config を配信する", async () => {
  const project = createTempProject({ copyConfig: true });
  const vrmDir = path.join(project.rootDir, "vroid-models");
  fs.mkdirSync(vrmDir, { recursive: true });
  fs.writeFileSync(
    path.join(vrmDir, "sakura.vrm"),
    makeVrmGlb({ name: "sakura", expressions: ["happy"] })
  );

  const logger = new Logger("TestServer");
  logger.info = () => undefined;
  logger.warn = () => undefined;
  logger.error = () => undefined;

  const character = new CharacterService({ config: project.config, logger });
  const port = await reservePort();
  const server = new AppServer({
    config: project.config,
    pipeline: createPipelineStub(),
    audio: {} as AudioIO,
    llm: { isAvailable: async () => true } as unknown as LanguageModel,
    stt: { isAvailable: async () => true } as unknown as SpeechToText,
    tts: { isAvailable: async () => true } as unknown as TextToSpeech,
    character,
    logger,
    version: "test",
    port,
    frontendDirs: [],
  });

  const messages: Record<string, unknown>[] = [];
  let socket: WebSocket | null = null;
  try {
    await server.start();
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.on("error", () => undefined);
    socket.on("message", (data) => {
      messages.push(JSON.parse(String(data)) as Record<string, unknown>);
    });

    await waitFor(() => messages.find((message) => message.type === "hello"), "hello の受信");

    const response = await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ avatar: { model_path: "vroid-models/sakura.vrm" } }),
    });
    assert.equal(response.status, 200);

    const notified = await waitFor(
      () => messages.find((message) => message.type === "avatar_config"),
      "avatar_config の受信"
    );
    const avatar = notified.avatar as { renderer: string; modelUrl: string };
    assert.equal(avatar.renderer, "vrm");
    assert.equal(avatar.modelUrl, "/vroid-models/sakura.vrm");
  } finally {
    socket?.close();
    await server.stop();
    project.cleanup();
  }
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/avatar-catalog.test.js dist-test/tests/avatar-payload.test.js dist-test/tests/api-models-avatar-rvc.test.js dist-test/tests/app-server.test.js
```

Expected: FAIL（VRM が列挙されない / `renderer` が `vrm` にならない）。

- [ ] **Step 3: 最小限の実装を書く**

`src/backend/services/avatarCatalog.ts` を次の内容へ置き換える。

```ts
import * as fs from "fs";
import * as path from "path";
import {
  AvatarModelInfo,
  createAvatarModelInfo,
  parseModel3Json,
} from "../../shared/avatar/modelCatalog";
import { extractGlbJsonChunk, parseVrmMetadata } from "../../shared/avatar/vrmMetadata";

/**
 * Live2D モデルを置くディレクトリ名（プロジェクトルート直下）。
 * 旧名 `live2d-models` と、VTube Studio の書き出しでよく使う `Live2DModels` の両方を見る。
 */
export const AVATAR_MODEL_DIRS = ["live2d-models", "Live2DModels"] as const;

/** VRM モデルを置くディレクトリ名（プロジェクトルート直下） */
export const VRM_MODEL_DIRS = ["vroid-models"] as const;

/** GLB のヘッダーと JSON チャンクだけを読む（VRM 全体をメモリへ載せない） */
function readVrmMetadata(
  filePath: string
): { name: string; expressions: string[] } | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const header = Buffer.alloc(20);
    if (fs.readSync(fd, header, 0, 20, 0) < 20) {
      return null;
    }
    const jsonLength = header.readUInt32LE(12);
    if (jsonLength <= 0 || jsonLength > 4 * 1024 * 1024) {
      return null;
    }
    const jsonBuffer = Buffer.alloc(jsonLength);
    if (fs.readSync(fd, jsonBuffer, 0, jsonLength, 20) < jsonLength) {
      return null;
    }
    const jsonText = extractGlbJsonChunk(Buffer.concat([header, jsonBuffer]));
    const meta = jsonText ? parseVrmMetadata(jsonText) : null;
    return meta ? { name: meta.name, expressions: meta.expressions } : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
    }
  }
}

/** `vroid-models/*.vrm`（直下のみ）を列挙する */
function listVrmModels(rootDir: string): AvatarModelInfo[] {
  const models: AvatarModelInfo[] = [];
  for (const dirName of VRM_MODEL_DIRS) {
    const baseDir = path.join(rootDir, dirName);
    if (!fs.existsSync(baseDir)) {
      continue;
    }
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".vrm")) {
        continue;
      }
      const full = path.join(baseDir, entry.name);
      const meta = readVrmMetadata(full);
      models.push(
        createAvatarModelInfo({
          relativePath: path.relative(rootDir, full),
          label: meta?.name || path.basename(entry.name, path.extname(entry.name)),
          kind: "vrm",
          meta: { expressions: meta?.expressions ?? [], motions: [] },
        })
      );
    }
  }
  return models;
}

/**
 * `live2d-models/<dir>/*.model3.json` / `Live2DModels/<dir>/*.model3.json` を列挙する
 * （ディレクトリが無ければ空配列）。壊れた JSON でも候補には残す（画面で選べるようにするため）。
 */
function listLive2DModels(rootDir: string): AvatarModelInfo[] {
  const models: AvatarModelInfo[] = [];

  for (const dirName of AVATAR_MODEL_DIRS) {
    const baseDir = path.join(rootDir, dirName);
    if (!fs.existsSync(baseDir)) {
      continue;
    }

    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const dir = path.join(baseDir, entry.name);
      for (const file of fs.readdirSync(dir)) {
        if (!file.toLowerCase().endsWith(".model3.json")) {
          continue;
        }
        const full = path.join(dir, file);
        let meta = { expressions: [] as string[], motions: [] as string[] };
        try {
          meta = parseModel3Json(JSON.parse(fs.readFileSync(full, "utf-8"))) ?? meta;
        } catch {
          // 解析できなくても候補としては返す
        }
        models.push(
          createAvatarModelInfo({
            relativePath: path.relative(rootDir, full),
            label: entry.name,
            kind: "live2d",
            meta,
          })
        );
      }
    }
  }

  return models;
}

/** アバターモデル（Live2D + VRM）を列挙する（ディレクトリが無ければ空配列） */
export function listAvatarModels(rootDir: string): AvatarModelInfo[] {
  return [...listLive2DModels(rootDir), ...listVrmModels(rootDir)].sort(
    (a, b) => a.label.localeCompare(b.label) || a.path.localeCompare(b.path)
  );
}
```

`src/backend/server/avatarPayload.ts` の `renderer` を変更する。

```ts
  const renderer: AvatarConfigPayload["renderer"] = config.enabled
    ? model
      ? model.kind === "vrm"
        ? "vrm"
        : "live2d"
      : "sprite"
    : "none";

  return {
    enabled: config.enabled,
    renderer,
    modelUrl: model?.url ?? "",
    spriteUrl: toSpriteUrl(config.sprite_image),
    scale: config.scale,
    offsetX: config.offset_x,
    offsetY: config.offset_y,
    background: config.background,
    expressions: { ...config.expressions },
    motions: { ...config.motions },
    emotionStyles: { ...config.emotion_styles },
    idleMotionIntervalSeconds: config.idle_motion_interval_seconds,
    lipSync: { sliceMs: 20, smoothing: config.lip_sync_smoothing, gain: config.lip_sync_gain },
    emotionTags: Object.keys(config.expressions),
  };
```

`src/backend/server/AppServer.ts` の import を変更する。

```ts
import { AVATAR_MODEL_DIRS, VRM_MODEL_DIRS, listAvatarModels } from "../services/avatarCatalog";
```

`mountStatic()` の Live2D ループの直後に追加する。

```ts
    // VRM モデル（`vroid-models/`）を配信する
    for (const dirName of VRM_MODEL_DIRS) {
      const modelDir = path.join(this.deps.config.rootDir, dirName);
      if (!fs.existsSync(modelDir)) {
        continue;
      }
      this.app.use(
        `/${dirName}`,
        express.static(modelDir, { etag: false, lastModified: false })
      );
      this.logger.info(`VRM モデルを配信します: ${dirName}`);
    }
```

`src/backend/server/ApiRouter.ts` のコメントとメッセージを変更する。

```ts
  /**
   * アバターモデル（Live2D / VRM）の切り替え。
   * 一覧（`listAvatarModels`）に一致するパスだけ許可する。
   */
```

```ts
        message: "アバターの表示を止めました",
```

```ts
      res.status(400).json({
        error: `アバターモデルが見つかりません: ${requested || "(未設定)"}（Live2DModels/ または vroid-models/ を確認してください）`,
      });
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/avatar-catalog.test.js dist-test/tests/avatar-payload.test.js dist-test/tests/api-models-avatar-rvc.test.js dist-test/tests/app-server.test.js
```

Expected: PASS。

- [ ] **Step 5: コミットする**

```powershell
git add src/backend/services/avatarCatalog.ts src/backend/server/avatarPayload.ts src/backend/server/AppServer.ts src/backend/server/ApiRouter.ts tests/avatar-catalog.test.ts tests/avatar-payload.test.ts tests/api-models-avatar-rvc.test.ts tests/app-server.test.ts
git commit -m "feat(avatar): VRM モデルの列挙・配信・切替に対応" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: VrmRenderer と遅延バンドル

**Files:**
- Modify: `package.json` / `package-lock.json`
- Modify: `src/frontend/avatar/types.ts`
- Modify: `src/frontend/avatar/AvatarStage.ts`（`playMotion` のシグネチャと型の re-export のみ）
- Modify: `src/frontend/avatar/Live2DRenderer.ts`
- Modify: `src/frontend/avatar/SpriteRenderer.ts`
- Modify: `src/frontend/avatar/NullRenderer.ts`
- Create: `src/frontend/avatar/VrmRenderer.ts`
- Create: `src/frontend/avatar/vrm/vendor.ts`
- Modify: `scripts/build.js`
- Modify: `scripts/ensure-build.js`
- Modify: `src/frontend/style.css`

**Interfaces:**
- Consumes: `computeVrmFraming`, `resolveVrmExpression`, `VRM_GESTURES`, `sampleVrmIdle`, `sampleVrmBlink`
- Produces:
  - `AvatarRendererName = "live2d" | "vrm" | "sprite" | "none"`
  - `AvatarRenderer.setExpression(name, emotion?)` / `playMotion(group, emotion?)`
  - `class VrmRenderer implements AvatarRenderer`（`name = "vrm"`）
  - `window.SumikaVrm` と `dist/frontend/vrm.js`

- [ ] **Step 1: 依存を追加する**

Run:

```powershell
npm install --save-dev --save-exact three@0.187.0 @types/three@0.187.0 @pixiv/three-vrm@3.6.1
```

Expected: `package.json` の `devDependencies` に `"three": "0.187.0"`、
`"@types/three": "0.187.0"`、`"@pixiv/three-vrm": "3.6.1"` が入る。

- [ ] **Step 2: 型と既存レンダラのシグネチャを変更する**

`src/frontend/avatar/types.ts`:

```ts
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
  /** group は Live2D 用。emotion は VRM の手続きモーション用 */
  playMotion(group: string | null, emotion?: EmotionKey | null): void;
  destroy(): void;
}
```

`src/frontend/avatar/AvatarStage.ts` の先頭を変更する（VRM 分岐は Task 8 で追加）。

```ts
import type { AvatarConfigPayload } from "../../shared/protocol";
import { Live2DRenderer } from "./Live2DRenderer";
import { NullRenderer } from "./NullRenderer";
import { SpriteRenderer } from "./SpriteRenderer";
import type { AvatarRenderer, AvatarRendererName } from "./types";

export type { AvatarRendererName } from "./types";
```

`AvatarStage.playMotion` を変更する。

```ts
  playMotion(group: string | null): void {
    this.renderer.playMotion(group);
  }
```

`src/frontend/avatar/Live2DRenderer.ts` の `playMotion` を変更する。

```ts
  playMotion(group: string | null): void {
    if (!this.model || !group) {
      return;
    }
    // ターン途中の感情変化は、再生中の NORMAL モーションごと上書きする必要がある
    void this.model.motion(group, undefined, MOTION_PRIORITY_FORCE).catch(() => false);
  }
```

`src/frontend/avatar/SpriteRenderer.ts` の `playMotion` を変更する。

```ts
  playMotion(_group: string | null): void {
    // sprite ではモーションを持たない
  }
```

`src/frontend/avatar/NullRenderer.ts` の `playMotion` を変更する。

```ts
  playMotion(_group: string | null): void {
    // 何もしない
  }
```

- [ ] **Step 3: ベンダーバンドルを作る**

`src/frontend/avatar/vrm/vendor.ts`:

```ts
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";

/**
 * VRM レンダラ用のベンダーバンドル。
 * `live2d.js` と同じく、VRM を選んだときだけ遅延ロードされる。
 */
(window as unknown as { SumikaVrm?: unknown }).SumikaVrm = {
  THREE,
  GLTFLoader,
  VRMLoaderPlugin,
  VRMUtils,
};
```

- [ ] **Step 4: VrmRenderer を実装する**

`src/frontend/avatar/VrmRenderer.ts`:

```ts
import type * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { EmotionKey } from "../../shared/avatar/emotion";
import type { AvatarConfigPayload } from "../../shared/protocol";
import { computeVrmFraming } from "../../shared/avatar/vrmFraming";
import { resolveVrmExpression } from "../../shared/avatar/vrmMapping";
import {
  sampleVrmBlink,
  sampleVrmIdle,
  VRM_GESTURES,
  type AxisOffset,
  type VrmPoseOffset,
} from "../../shared/avatar/vrmMotion";
import type { AvatarRenderer } from "./types";

interface GltfLoaderLike {
  register(callback: (parser: unknown) => unknown): void;
  loadAsync(url: string): Promise<{ userData: { vrm?: VRM } }>;
}

interface VrmVendor {
  THREE: typeof import("three");
  GLTFLoader: new () => GltfLoaderLike;
  VRMLoaderPlugin: new (parser: unknown) => unknown;
  VRMUtils: {
    rotateVRM0(vrm: VRM): void;
    removeUnnecessaryVertices(object: THREE.Object3D): void;
    combineSkeletons(object: THREE.Object3D): void;
    deepDispose(object: THREE.Object3D): void;
  };
}

interface VrmWindow {
  SumikaVrm?: VrmVendor | { error: string };
}

const VENDOR_URL = "vrm.js";
const VENDOR_TIMEOUT_MS = 15000;
const FOV_DEG = 30;
const MODEL_HEIGHT_RATIO = 0.92;
const BLINK_DURATION_MS = 120;

function currentVendor(): VrmVendor | { error: string } | undefined {
  return (window as unknown as VrmWindow).SumikaVrm;
}

function isVendor(value: VrmVendor | { error: string }): value is VrmVendor {
  return typeof (value as VrmVendor).GLTFLoader === "function";
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL(src, document.baseURI).toString();
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`VRM ランタイムを読み込めません: ${script.src}`));
    document.head.append(script);
  });
}

async function ensureVendor(): Promise<VrmVendor> {
  const existing = currentVendor();
  if (existing) {
    if (isVendor(existing)) {
      return existing;
    }
    throw new Error(existing.error);
  }

  await loadScript(VENDOR_URL);

  const deadline = Date.now() + VENDOR_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const vendor = currentVendor();
    if (vendor) {
      if (isVendor(vendor)) {
        return vendor;
      }
      throw new Error(vendor.error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("VRM ランタイムの初期化がタイムアウトしました");
}

function applyPose(
  node: THREE.Object3D | null,
  ...offsets: Array<AxisOffset | undefined>
): void {
  if (!node) {
    return;
  }
  let x = 0;
  let y = 0;
  let z = 0;
  for (const offset of offsets) {
    x += offset?.x ?? 0;
    y += offset?.y ?? 0;
    z += offset?.z ?? 0;
  }
  node.rotation.set(x, y, z);
}

/** VRM（three-vrm）の描画。口パク・表情・手続きモーション・まばたき・spring bone を担う */
export class VrmRenderer implements AvatarRenderer {
  readonly name = "vrm" as const;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private root: THREE.Group | null = null;
  private vrm: VRM | null = null;
  private vendorUtils: VrmVendor["VRMUtils"] | null = null;
  private container: HTMLElement | null = null;
  private config: AvatarConfigPayload | null = null;
  private loading: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private raf = 0;
  private lastFrame = 0;
  private startedAt = 0;
  private baseHeight = 0;
  private mouthLevel = 0;
  private expressionName: string | null = null;
  private gesture: { emotion: EmotionKey; startedAt: number } | null = null;
  private nextBlinkAt = 0;
  private blinkStart: number | null = null;
  private readonly handleResize = (): void => this.layout();

  async mount(container: HTMLElement, config: AvatarConfigPayload): Promise<void> {
    this.destroy();
    this.container = container;
    this.config = config;
    if (!config.modelUrl) {
      throw new Error("VRM の modelUrl が空です");
    }

    const loading = document.createElement("div");
    loading.className = "avatar-vrm-loading";
    loading.textContent = "VRM を読み込み中…";
    container.append(loading);
    this.loading = loading;

    try {
      const vendor = await ensureVendor();
      this.vendorUtils = vendor.VRMUtils;
      const THREE = vendor.THREE;

      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.className = "avatar-vrm-canvas";
      container.append(renderer.domElement);
      this.renderer = renderer;

      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 0.8));
      const light = new THREE.DirectionalLight(0xffffff, 1.0);
      light.position.set(1, 2, 3);
      scene.add(light);
      this.scene = scene;

      const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.1, 100);
      this.camera = camera;

      const loader = new vendor.GLTFLoader();
      loader.register((parser) => new vendor.VRMLoaderPlugin(parser));
      const gltf = await loader.loadAsync(config.modelUrl);
      const vrm = gltf.userData.vrm;
      if (!vrm) {
        throw new Error("VRM データが見つかりません");
      }

      if (vrm.meta.metaVersion === "0") {
        vendor.VRMUtils.rotateVRM0(vrm);
      }
      vendor.VRMUtils.removeUnnecessaryVertices(vrm.scene);
      vendor.VRMUtils.combineSkeletons(vrm.scene);

      const box = new THREE.Box3().setFromObject(vrm.scene);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      if (!(size.y > 0)) {
        throw new Error("VRM の高さを取得できません");
      }
      vrm.scene.position.sub(center);

      const root = new THREE.Group();
      root.add(vrm.scene);
      scene.add(root);
      this.root = root;
      this.vrm = vrm;
      this.baseHeight = size.y;

      this.layout();
      this.startedAt = performance.now();
      this.lastFrame = this.startedAt;
      this.nextBlinkAt = this.startedAt + 2500 + Math.random() * 3500;
      this.blinkStart = null;
      this.gesture = null;
      this.expressionName = null;
      this.mouthLevel = 0;

      window.addEventListener("resize", this.handleResize);
      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(() => this.layout());
        this.resizeObserver.observe(container);
      }

      this.loading?.remove?.();
      this.loading = null;
      renderer.domElement.dataset.vrm = "ready";
      this.raf = requestAnimationFrame(this.loop);
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  setMouth(level: number): void {
    this.mouthLevel = Math.min(1, Math.max(0, level));
  }

  setExpression(name: string | null, emotion?: EmotionKey | null): void {
    const manager = this.vrm?.expressionManager;
    if (!manager) {
      this.expressionName = null;
      return;
    }
    const available = new Set(Object.keys(manager.expressionMap));
    const next = resolveVrmExpression(name, emotion, available);
    if (this.expressionName && this.expressionName !== next) {
      manager.setValue(this.expressionName, 0);
    }
    this.expressionName = next;
    if (next) {
      manager.setValue(next, 1);
    }
  }

  playMotion(_group: string | null, emotion?: EmotionKey | null): void {
    if (!emotion || !VRM_GESTURES[emotion]) {
      return;
    }
    this.gesture = { emotion, startedAt: performance.now() };
  }

  destroy(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    window.removeEventListener("resize", this.handleResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.loading?.remove?.();
    this.loading = null;

    if (this.vrm) {
      try {
        this.vendorUtils?.deepDispose(this.vrm.scene);
      } catch {
        // 破棄時の失敗は無視する
      }
    }
    this.vrm = null;
    this.root = null;
    this.scene = null;
    this.camera = null;
    try {
      this.renderer?.dispose();
    } catch {
      // 同上
    }
    this.renderer?.domElement.remove?.();
    this.renderer = null;
    this.vendorUtils = null;
    this.container = null;
    this.config = null;
    this.baseHeight = 0;
    this.mouthLevel = 0;
    this.expressionName = null;
    this.gesture = null;
    this.blinkStart = null;
    this.nextBlinkAt = 0;
  }

  private readonly loop = (): void => {
    if (!this.renderer || !this.scene || !this.camera || !this.vrm) {
      return;
    }
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const delta = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    this.updatePose(now, delta);
    this.renderer.render(this.scene, this.camera);
  };

  private updatePose(now: number, delta: number): void {
    const vrm = this.vrm;
    if (!vrm) {
      return;
    }

    if (this.blinkStart === null && now >= this.nextBlinkAt) {
      this.blinkStart = now;
      this.nextBlinkAt = now + 2500 + Math.random() * 3500;
    }
    const blinkElapsed = this.blinkStart === null ? null : now - this.blinkStart;
    const blink = blinkElapsed === null ? 0 : sampleVrmBlink(blinkElapsed, BLINK_DURATION_MS);
    if (blinkElapsed !== null && blinkElapsed >= BLINK_DURATION_MS) {
      this.blinkStart = null;
    }

    const idle = sampleVrmIdle(now - this.startedAt);
    let gesturePose: VrmPoseOffset = {};
    const gestureSpec = this.gesture ? VRM_GESTURES[this.gesture.emotion] : undefined;
    if (gestureSpec && this.gesture) {
      gesturePose = gestureSpec.sample(now - this.gesture.startedAt);
      if (now - this.gesture.startedAt >= gestureSpec.durationMs) {
        this.gesture = null;
      }
    } else if (this.gesture) {
      this.gesture = null;
    }

    const humanoid = vrm.humanoid;
    applyPose(humanoid.getNormalizedBoneNode("neck"), idle.neck, gesturePose.neck);
    applyPose(humanoid.getNormalizedBoneNode("head"), undefined, gesturePose.head);
    applyPose(humanoid.getNormalizedBoneNode("spine"), idle.spine, gesturePose.spine);
    applyPose(humanoid.getNormalizedBoneNode("chest"), idle.chest, gesturePose.chest);
    applyPose(humanoid.getNormalizedBoneNode("hips"), idle.hips, gesturePose.hips);

    const manager = vrm.expressionManager;
    if (manager) {
      if (manager.getExpression("aa")) {
        manager.setValue("aa", this.mouthLevel);
      }
      if (this.expressionName) {
        manager.setValue(this.expressionName, 1);
      }
      if (manager.getExpression("blink")) {
        manager.setValue("blink", blink);
      }
    }
    vrm.update(delta);
  }

  private layout(): void {
    if (!this.renderer || !this.camera || !this.root || !this.container || !this.config) {
      return;
    }
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    const framing = computeVrmFraming({
      modelHeight: this.baseHeight,
      viewportWidth: width,
      viewportHeight: height,
      fovDeg: FOV_DEG,
      heightRatio: MODEL_HEIGHT_RATIO,
      scale: this.config.scale,
      offsetX: this.config.offsetX,
      offsetY: this.config.offsetY,
    });
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.near = Math.max(0.01, framing.distance / 100);
    this.camera.far = Math.max(100, framing.distance * 10);
    this.camera.position.set(0, 0, framing.distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.root.position.set(framing.modelX, framing.modelY, 0);
  }
}
```

- [ ] **Step 5: ビルドと鮮度チェックに vrm.js を追加する**

`scripts/build.js` の Live2D バンドルの直後に追加する。

```js
// VRM は three.js を含むため別バンドルにする（VRM を選んだときだけ読み込む）
esbuild.buildSync({
  entryPoints: [path.join(srcDir, "avatar", "vrm", "vendor.ts")],
  outfile: path.join(outDir, "vrm.js"),
  bundle: true,
  format: "iife",
  target: ["es2020"],
  platform: "browser",
  sourcemap: true,
  logLevel: "warning",
});
```

`console.log` の文言を変更する。

```js
console.log(
  `[build] 静的ファイル ${copied} 件をコピーし、app.js / live2d.js / vrm.js をバンドルしました -> ${path.relative(root, outDir)}`
);
```

`scripts/ensure-build.js` の `REQUIRED_OUTPUTS` に追加する。

```js
  path.join("dist", "frontend", "live2d.js"),
  path.join("dist", "frontend", "vrm.js"),
```

`STAMP_OUTPUTS` にも追加する。

```js
  path.join("dist", "frontend", "live2d.js"),
  path.join("dist", "frontend", "vrm.js"),
```

- [ ] **Step 6: CSS を追加する**

`src/frontend/style.css` の `.avatar-live2d-canvas` の直後に追加する。

```css
/* VRM（three.js の canvas）。Live2D と同じくステージ全面に敷く */
.avatar-vrm-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

/* VRM の読み込み中表示 */
.avatar-vrm-loading {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  color: rgba(255, 255, 255, 0.75);
  font-size: 14px;
  pointer-events: none;
}
```

- [ ] **Step 7: typecheck と build を確認する**

Run:

```powershell
npm run typecheck
npm run build
Get-Item dist/frontend/vrm.js | Select-Object FullName, Length
Select-String -Path dist/frontend/app.js -Pattern "REVISION"
```

Expected: `dist/frontend/vrm.js` が生成され、サイズが 500,000 bytes 以上。
`Select-String` が何も返さない（three が `app.js` に含まれていない）。`npm run typecheck` は無出力で成功。

- [ ] **Step 8: コミットする**

```powershell
git add package.json package-lock.json src/frontend/avatar/types.ts src/frontend/avatar/AvatarStage.ts src/frontend/avatar/Live2DRenderer.ts src/frontend/avatar/SpriteRenderer.ts src/frontend/avatar/NullRenderer.ts src/frontend/avatar/VrmRenderer.ts src/frontend/avatar/vrm/vendor.ts scripts/build.js scripts/ensure-build.js src/frontend/style.css
git commit -m "feat(avatar): VRM レンダラと遅延バンドルを追加" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: AvatarStage の VRM 選択とアプリ配線

**Files:**
- Modify: `src/frontend/avatar/AvatarStage.ts`
- Modify: `src/frontend/StageView.ts`
- Modify: `src/frontend/app.ts`
- Modify: `src/frontend/CharacterPanel.ts`
- Test: `tests/frontend-script.test.ts`

**Interfaces:**
- Consumes: `VrmRenderer`, `selectEmotionMotion`, `AvatarRendererName`
- Produces:
  - `AvatarStage.mount()` が `renderer: "vrm"` で `VrmRenderer` を使い、失敗時は sprite
  - `StageView.setExpression(name, emotion?)` / `playMotion(group, emotion?)`
  - `app.ts` が `tts_audio.emotion` を VRM へ渡す
  - `CharacterPanel` が VRM を `（VRM）` 表記で出す

- [ ] **Step 1: 失敗するテストを書く**

`tests/frontend-script.test.ts` の `windowStub` に `removeEventListener` を追加する。

```ts
  const windowStub = {
    location,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    // beforeunload でのリソース解放を登録できるようにする（ブラウザでは常に存在する）
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
```

`CATALOG.avatar.models` に `kind` を追加し、VRM の候補を追加する。

```ts
  avatar: {
    enabled: true,
    current: "Live2DModels/hiyori_vts/hiyori.model3.json",
    models: [
      {
        path: "Live2DModels/hiyori_vts/hiyori.model3.json",
        url: "/Live2DModels/hiyori_vts/hiyori.model3.json",
        label: "hiyori_vts",
        kind: "live2d",
        expressions: [],
        motions: ["Idle", "M01"],
      },
      {
        path: "Live2DModels/sachii_face2/sachii_face2.model3.json",
        url: "/Live2DModels/sachii_face2/sachii_face2.model3.json",
        label: "sachii_face2",
        kind: "live2d",
        expressions: [],
        motions: [],
      },
      {
        path: "vroid-models/sakura.vrm",
        url: "/vroid-models/sakura.vrm",
        label: "sakura",
        kind: "vrm",
        expressions: ["happy", "aa"],
        motions: [],
      },
    ],
  },
```

テストを末尾に追加する。

```ts
test("メニューに VRM モデルが（VRM）付きで表示される", async () => {
  const { elements, ws } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });
  elements.get("btnMenu")!.trigger("click");
  await flush();

  const labels = elements.get("avatarModel")!.children.map((option) => option.textContent);
  assert.ok(labels.includes("sakura（VRM）"), labels.join(" / "));
});

test("VRM が表示できないときは sprite にフォールバックしてトーストする", async () => {
  const { elements, ws } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });
  await flush();

  ws?.onmessage?.({
    data: JSON.stringify({
      type: "avatar_config",
      avatar: {
        ...HELLO.avatar,
        renderer: "vrm",
        modelUrl: "/vroid-models/sakura.vrm",
      },
    }),
  });
  await flush();
  await flush();
  await flush();

  assert.match(elements.get("toast")!.textContent, /VRM モデルは表示できませんでした/);
});

test("tts_audio の感情付きイベントで落ちない", async () => {
  const { ws } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });
  await flush();

  assert.doesNotThrow(() => {
    ws?.onmessage?.({
      data: JSON.stringify({
        type: "event",
        event: {
          type: "tts_audio",
          utteranceId: "u1",
          text: "やあ",
          expression: null,
          emotion: "happy",
          audio: "",
          volumes: [],
        },
      }),
    });
  });
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/frontend-script.test.js
```

Expected: FAIL（`sakura（VRM）` が無い、VRM フォールバックのトーストが出ない）。

- [ ] **Step 3: 最小限の実装を書く**

`src/frontend/avatar/AvatarStage.ts` を次の内容へ置き換える。

```ts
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

  destroy(): void {
    this.generation += 1;
    this.renderer.destroy();
    this.renderer = new NullRenderer();
  }
}
```

`src/frontend/StageView.ts` の import とメソッドを変更する。

```ts
import type { EmotionKey } from "../shared/avatar/emotion";
```

```ts
  setExpression(name: string | null, emotion?: EmotionKey | null): void {
    this.avatar.setExpression(name, emotion);
  }

  playMotion(group: string | null, emotion?: EmotionKey | null): void {
    this.avatar.playMotion(group, emotion);
  }
```

`src/frontend/app.ts` の import を変更する。

```ts
import type { EmotionKey } from "../shared/avatar/emotion";
import { selectEmotionMotion, selectMotionGroup } from "../shared/avatar/motionSelection";
```

フィールドを追加する。

```ts
  /** 現在再生中の VRM 感情モーション（同一感情の連続再生を抑制） */
  private currentEmotionMotion: EmotionKey | null = null;
```

`llm_started` のリセットを変更する。

```ts
      case "llm_started":
        this.caption = "";
        this.currentMotion = null;
        this.currentEmotionMotion = null;
        this.stage.setCaption("", false);
        break;
```

`tts_audio` を変更する。

```ts
      case "tts_audio": {
        this.stage.setExpression(event.expression ?? null, event.emotion ?? null);
        const group = selectMotionGroup(this.avatarMotions, event.emotion, this.currentMotion);
        const emotionMotion = selectEmotionMotion(
          event.emotion ?? null,
          this.currentEmotionMotion
        );
        if (group) {
          this.currentMotion = group;
        }
        if (emotionMotion) {
          this.currentEmotionMotion = emotionMotion;
        }
        this.stage.playMotion(group, emotionMotion);
        this.audioPlayer?.enqueue(event);
        break;
      }
```

`speech_reset` のリセットを変更する。

```ts
      case "speech_reset":
        // 言語ガードの読み直し。旧言語の音声・キューの世代を進めて破棄する
        this.audioPlayer?.stop();
        // 読み直し後、同じ感情でもモーションを再生し直せるようにする
        this.currentMotion = null;
        this.currentEmotionMotion = null;
        view.addSystemNote(getLanguagePack(this.language).prompt.speechResetNote);
        break;
```

`mountAvatar` のフォールバック通知を変更する。

```ts
  private async mountAvatar(avatar: AvatarConfigPayload): Promise<void> {
    const used = await this.stage.mountAvatar(avatar);
    if (used !== "sprite") {
      return;
    }
    if (avatar.renderer === "live2d") {
      this.view.showToast(
        "この Live2D モデルは表示できませんでした（立ち絵に切り替えました）",
        "error"
      );
    } else if (avatar.renderer === "vrm") {
      this.view.showToast(
        "この VRM モデルは表示できませんでした（立ち絵に切り替えました）",
        "error"
      );
    }
  }
```

`src/frontend/CharacterPanel.ts` のラベルと注記を変更する。

```ts
    for (const model of avatarModels) {
      const label = model.kind === "vrm" ? `${model.label}（VRM）` : model.label;
      avatarOptions.push({
        value: model.path,
        label:
          model.path === avatarCurrent && catalog.avatar?.enabled
            ? `${label}（使用中）`
            : label,
      });
    }
```

```ts
    if (avatarModels.length === 0) {
      notes.push("アバターモデルがありません（Live2DModels/ または vroid-models/ に配置してください）");
    }
```

```ts
    const avatar = avatarModels.find((model) => model.path === this.view.avatarModel.value);
    if (
      avatar &&
      avatar.kind === "live2d" &&
      avatar.expressions.length === 0 &&
      avatar.motions.length === 0
    ) {
      notes.push("このモデルは表情・モーションの定義がありません（口パクは動きます）");
    }
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run pretest
node --test --test-timeout=30000 dist-test/tests/frontend-script.test.js
```

Expected: PASS（追加した 3 テストを含む）。

- [ ] **Step 5: コミットする**

```powershell
git add src/frontend/avatar/AvatarStage.ts src/frontend/StageView.ts src/frontend/app.ts src/frontend/CharacterPanel.ts tests/frontend-script.test.ts
git commit -m "feat(avatar): VRM レンダラを画面へ配線" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: 素材配置・gitignore・ドキュメント・最終検証

**Files:**
- Move: `vroid/sakura.vrm` → `vroid-models/sakura.vrm`
- Modify: `.gitignore`
- Modify: `README.md`
- Modify: `docs/REDESIGN.md`
- Modify: `AGENTS.md`
- Modify: `docs/TODO.md`

**Interfaces:**
- Consumes: すべての前タスク
- Produces: 実運用可能な VRM 配置とドキュメント

- [ ] **Step 1: VRM を正式な置き場へ移動する**

Run:

```powershell
New-Item -ItemType Directory -Force "vroid-models" | Out-Null
Move-Item "vroid\sakura.vrm" "vroid-models\sakura.vrm"
Get-ChildItem "vroid-models", "vroid" | Select-Object FullName
```

Expected: `vroid-models/sakura.vrm` があり、`vroid/sakura.vroid` が残っている。

- [ ] **Step 2: .gitignore に追加する**

`.gitignore` の Live2D の節の後に追加する。

```gitignore
# VRM モデルと VRoid Studio のプロジェクト（ライセンス・サイズのため再配布しない）
vroid-models/
vroid/
```

- [ ] **Step 3: README を更新する**

`README.md` の「Live2D アバター（任意）」の節の後に追加する。

```markdown
### VRM アバター（任意）

VRoid Studio などで書き出した VRM 1.0 モデルは `vroid-models/<name>.vrm` に置きます。
ハンバーガーメニューの「見た目・声」から `（VRM）` 付きのモデルを選ぶと切り替わります。

- 表示・口パク・表情・手続きモーション・まばたき/呼吸に対応します
- `avatar.scale` / `avatar.offset_x` / `avatar.offset_y` で大きさと位置を調整できます
  （`offset_y = 0.5` で全身、既定の `0.85` は上半身寄り）
- VRM は three.js + `@pixiv/three-vrm` を含む `vrm.js` を VRM 選択時だけ遅延ロードします
- 読み込みに失敗した場合は CSS 立ち絵（sprite）へフォールバックします
- ライセンスは VRM のメタ情報に従ってください。`vroid-models/` は gitignore です
```

- [ ] **Step 4: docs/REDESIGN.md を更新する**

§13.3 の箇条書きを次の内容へ更新する。

```markdown
- `GET /api/avatar/models` は `live2d-models/<dir>/*.model3.json`、
  `Live2DModels/<dir>/*.model3.json`、`vroid-models/*.vrm` を列挙する。
  `AvatarModelInfo.kind` は `live2d` / `vrm`。壊れた JSON / VRM も候補として残す。
- `hello.avatar` は `buildAvatarPayload()`（`server/avatarPayload.ts`）が組み立てる。
  `renderer` は `live2d` / `vrm` / `sprite` / `none`。
- Live2D / VRM のモデルディレクトリは実際の名前（`/Live2DModels` / `/live2d-models` /
  `/vroid-models`）で静的配信し、Cubism Core は `/live2d-core/` で配信する。
- `vendor/`・`live2d-models/`・`Live2DModels/`・`vroid-models/`・`vroid/` は gitignore。
  CI はモデル無しで通る。
- VRM の表情は `avatar.expressions` を優先し、空なら `shared/avatar/vrmMapping.ts` の
  既定対応（happy / angry / sad / surprised / shy→relaxed / thinking→neutral）を使う。
- VRM の手続きモーションは `shared/avatar/vrmMotion.ts`。`playMotion(group, emotion)` の
  `emotion` を使い、うなずき・首振り・首かしげ・仰け反りを生成する。
```

§13.5 の先頭の箇条書きを次の内容へ更新する。

```markdown
- `frontend/avatar/AvatarRenderer`（`mount` / `setMouth` / `setExpression` / `playMotion` / `destroy`）を
  `AvatarStage` が選ぶ。設定が `vrm` なら `VrmRenderer`、`live2d` なら `Live2DRenderer` を試し、
  失敗したら `sprite`（CSS 立ち絵）、無効なら `none`。
- `VrmRenderer` は three.js + `@pixiv/three-vrm` を使う。three を含むため
  **`dist/frontend/vrm.js` の別バンドル**にし、VRM 選択時だけ遅延ロードする。
  VRM は bbox 中心を `(offsetX, offsetY)` に置き、高さをステージの `0.92 × scale` に合わせる。
- VRM の読み込み失敗（ファイル不正・WebGL 不可・ランタイム無し）は warn を出して sprite へ落ちる。
  成功時は canvas に `data-vrm="ready"` を付ける。
- 口パクは VRM の `aa`、感情表情は preset 名、まばたきは `blink` を使う。
  まばたき・呼吸・体重移動・髪/服の揺れ（spring bone）は常時動く。
```

- [ ] **Step 5: AGENTS.md を更新する**

12 章の 12-23 の後に追加する。

```markdown
12-24. **VRM アバターは `vrm` レンダラ + `vrm.js` 遅延バンドル**
    - `AvatarStage` は設定の `vrm` / `live2d` を試し、失敗したら `sprite`。無効なら `none`
    - `three` / `@pixiv/three-vrm` は `src/frontend/avatar/vrm/vendor.ts` で別バンドル（`vrm.js`）にし、
      VRM 選択時だけ読み込む。`app.js` に three を含めない
    - `scripts/ensure-build.js` の必須成果物・鮮度基準に `vrm.js` を含める
      （忘れると起動時に古い `vrm.js` が使われる）
    - モデルは `vroid-models/*.vrm`（直下のみ）。`vroid-models/` と `vroid/` は gitignore
    - 一覧の `kind` は `live2d` / `vrm`。`avatar.model_path` は既存キーのまま
    - 表情は `avatar.expressions` を優先し、空なら `shared/avatar/vrmMapping.ts` の既定対応
      （shy→relaxed / thinking→neutral）
    - 手続きモーションは `shared/avatar/vrmMotion.ts`。`playMotion(group, emotion)` の
      `emotion` だけを使う（Live2D は従来どおり `group`）
    - レイアウトはスプライトと同じ中心アンカー。`offset_y = 0.5` で全身
```

「現在の状態」の Live2D の記述の後に追加する。

```markdown
- **VRM アバター（2026-12-06）**: `vroid-models/*.vrm` をハンバーガーメニューから選択できる。
  `vrm` レンダラは three.js + `@pixiv/three-vrm` を `vrm.js` として遅延ロードし、
  口パク・表情・手続きモーション（うなずき等）・まばたき/呼吸・spring bone を動かす。
  読み込み失敗時は sprite へフォールバックする。
```

- [ ] **Step 6: docs/TODO.md を更新する**

最終更新行を実行日とテスト件数に合わせる。

```markdown
最終更新: 2026-12-06（VRM アバター対応を追記）
```

「現在の実装状況」の表に追加する。

```markdown
| VRM アバター（`vrm` レンダラ・口パク・表情・手続きモーション） | ✅（`vroid-models/*.vrm`） |
```

- [ ] **Step 7: 全体を検証する**

Run:

```powershell
npm run verify
```

Expected: typecheck → test → build がすべて成功。`dist/frontend/vrm.js` が生成される。

- [ ] **Step 8: 手動で確認する**

1. `.\start.bat` を実行し、ブラウザで `http://localhost:3000/?mode=studio` を開く
2. ハンバーガーメニュー →「見た目・声」→ `sakura（VRM）` を選択
3. VRM が表示され、発話で口パク、感情タグで表情と手続きモーションが動く
4. まばたき・呼吸・髪/服の揺れが常時動く
5. Live2D に戻して既存どおり動く
6. `config/settings.toml` の `[avatar] offset_y = 0.5` に変えて再起動し、全身表示になる
7. `vroid-models/sakura.vrm` を一時的に `sakura.vrm.bak` へリネームして再選択し、
   sprite + トースト「この VRM モデルは表示できませんでした」が出る
8. `?mode=chat` で VRM が読み込まれない（`none`）
9. アプリを再起動して VRM が選択されたまま

- [ ] **Step 9: コミットする**

```powershell
git add .gitignore README.md docs/REDESIGN.md AGENTS.md docs/TODO.md
git commit -m "docs(avatar): VRM アバターの使い方と設計を追記" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 付録: 設計からの読み替え

- 設計書の `sampleVrmBlink(elapsedMs, intervalMs)` は、実装では
  `sampleVrmBlink(elapsedMs, durationMs = 120)` と読み替える。まばたきの**間隔**（2.5〜6 秒）は
  `VrmRenderer` 側で管理する。
- `VRMUtils.removeUnnecessaryJoints()` は three-vrm 3.6.1 で非推奨のため、
  `VRMUtils.combineSkeletons()` を使う。
