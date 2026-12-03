# Live2D / RVC モデル選択 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ハンバーガーメニューから Live2D モデルと RVC（声質変換）モデルを選べるようにし、選択を `settings.toml` に保存して即時反映する。

**Architecture:** 既存の `GET /api/models` を `rvc` / `avatar` で拡張し、`PUT /api/models/avatar|rvc` を追加する。Live2D は `AppServer` が `avatar` 設定の変化を検知して `avatar_config` を全クライアントへ配信し、`AvatarStage` が世代番号付きで再マウントする。RVC は `.pth` から index を自動ペアリングして保存し、ワーカーへ事前ロードを投げる。設定キーは増やさない。

**Tech Stack:** TypeScript 5 / Node.js 24 / `node:test` / Express + `ws` / esbuild（フロントは IIFE バンドル）/ `toml`

## Global Constraints

- 作業ブランチは `develop`（`main` は触らない）。設計書は `docs/superpowers/specs/2026-12-03-avatar-rvc-model-selection-design.md`
- **各タスクの完了時に `git commit` を実行しない。** 実装とレビューが終わったら `npm run verify` を実行し、ユーザーの手動確認を待つ。コミットはユーザーの明示指示後のみ（`CLAUDE.md` の Git 運用）
- `config/settings.toml` の保存方式は**既存の全体正規化（案 A）**。コメントは失われ、`.bak` に退避される。保存方式の変更はこの計画の対象外
- **新しい設定キーを追加しない。** `src/backend/config/schema.ts` と `config/settings.default.toml` は変更しない
- Live2D は `listAvatarModels()` の一覧に一致するパスだけ許可する
- RVC は `models/` 配下の `.pth` だけ許可する。index は `<name>.index` → `<name>_v2.index` → `<name>*.index` の順で自動ペアリングする
- モデル切替の反映: Live2D は即時（`avatar_config` 配信）、RVC は次の発話から
- 新規依存は追加しない。コメント・UI 文言・ログは日本語
- `tsconfig.json` は `strict` / `noUnusedLocals` / `noUnusedParameters`
- テストは `node:test`。ハング防止のため必ず `--test-timeout=30000` を付ける
- 変更後に必ず `npm run verify`（typecheck → test → build）

### ファイル構成（作成 / 変更）

| 種別 | パス | 責務 |
|---|---|---|
| 変更 | `src/shared/protocol.ts` | `RvcModelOption`、`ModelCatalog.rvc|avatar`、`avatar_config` メッセージ |
| 変更 | `src/backend/services/modelCatalog.ts` | `pickRvcIndex()` / `listRvcModels()` |
| 変更 | `src/backend/services/VoiceConversionService.ts` | `preload()`（ワーカーへ `/model`） |
| 変更 | `src/backend/server/ApiRouter.ts` | `GET /api/models` 拡張、`PUT /api/models/avatar|rvc` |
| 変更 | `src/backend/server/AppServer.ts` | `avatar` 変化の検知と `avatar_config` 配信 |
| 変更 | `src/backend/index.ts` | `VoiceConversionService` を `AppServer` へ渡す |
| 新規 | `src/frontend/api.ts` | `requestJson()` の共有化 |
| 新規 | `src/frontend/CharacterPanel.ts` | 「見た目・声」セレクトの読み込み・変更 |
| 変更 | `src/frontend/index.html` | ドロワーの「見た目・声」セクション |
| 変更 | `src/frontend/ChatView.ts` | 新しいセレクトと注記の DOM |
| 変更 | `src/frontend/MenuDrawer.ts` | `onOpen()` コールバック |
| 変更 | `src/frontend/SettingsPanel.ts` | `requestJson()` を `api.ts` から使う |
| 変更 | `src/frontend/app.ts` | `CharacterPanel` の配線、`avatar_config` の処理 |
| 変更 | `src/frontend/StageView.ts` | `mountAvatar()` がレンダラ名を返す |
| 変更 | `src/frontend/avatar/AvatarStage.ts` | レンダラ名の返却と世代番号 |
| 新規 | `tests/api-models-avatar-rvc.test.ts` | avatar / rvc の API |
| 変更 | `tests/model-catalog.test.ts` | RVC の列挙・ペアリング |
| 変更 | `tests/voice-conversion.test.ts` | `preload()` |
| 変更 | `tests/app-server.test.ts` | `avatar_config` 配信 |
| 変更 | `tests/frontend-script.test.ts` | UI と `avatar_config` 受信 |
| 変更 | `README.md` / `docs/REDESIGN.md` / `docs/RVC_PLAN.md` / `AGENTS.md` / `docs/TODO.md` | 利用手順と再発防止 |

---

### Task 1: 共有型と RVC モデル一覧・index ペアリング

**Files:**
- Modify: `src/shared/protocol.ts`
- Modify: `src/backend/services/modelCatalog.ts`
- Test: `tests/model-catalog.test.ts`

**Interfaces:**
- Produces:
  - `export interface RvcModelOption { path: string; indexPath: string; label: string; sizeBytes: number }`
  - `export function pickRvcIndex(modelFileName: string, indexFileNames: string[]): string`
  - `export function listRvcModels(modelsDir: string, prefix = "models"): RvcModelOption[]`
  - `ModelCatalog.rvc: { enabled: boolean; current: { modelPath: string; indexPath: string }; models: RvcModelOption[] }`
  - `ModelCatalog.avatar: { enabled: boolean; current: string; models: AvatarModelInfo[] }`
  - `ServerMessage` に `{ type: "avatar_config"; avatar: AvatarConfigPayload }`

- [ ] **Step 1: 失敗するテストを書く**

`tests/model-catalog.test.ts` の import を次のように変更する。

```ts
import {
  listRvcModels,
  listSherpaModels,
  listWhisperModels,
  llmModelMissingMessage,
  pickLlmModel,
  pickRvcIndex,
  suggestSherpaModelType,
} from "../src/backend/services/modelCatalog";
```

`createModelsDir()` の `notes.txt` の直後に、次のファイル作成を追加する。

```ts
  // RVC（.pth と index）
  fs.writeFileSync(path.join(modelsDir, "imadaMio.pth"), Buffer.alloc(4096));
  fs.writeFileSync(path.join(modelsDir, "imadaMio_v2.index"), Buffer.alloc(128));
  fs.writeFileSync(path.join(modelsDir, "guanguanV1.pth"), Buffer.alloc(2048));
  fs.writeFileSync(path.join(modelsDir, "guanguanV1.index"), Buffer.alloc(64));
  fs.writeFileSync(path.join(modelsDir, "noindex.pth"), Buffer.alloc(1024));
```

ファイル末尾に次のテストを追加する。

```ts
test("pickRvcIndex は完全一致 → _v2 → 前方一致の順で index を選ぶ", () => {
  assert.equal(pickRvcIndex("imadaMio.pth", ["imadaMio_v2.index"]), "imadaMio_v2.index");
  assert.equal(pickRvcIndex("voice.pth", ["voice_v2.index", "voice.index"]), "voice.index");
  assert.equal(pickRvcIndex("voice.pth", ["voice_custom.index", "voice_alt.index"]), "voice_alt.index");
  assert.equal(pickRvcIndex("voice.pth", ["other.index"]), "");
  assert.equal(pickRvcIndex("VOICE.PTH", ["voice_V2.INDEX"]), "voice_V2.INDEX");
});

test("listRvcModels は .pth を列挙し、index を自動ペアリングする", () => {
  const { modelsDir, cleanup } = createModelsDir();
  try {
    const models = listRvcModels(modelsDir);
    assert.deepEqual(
      models.map((model) => model.path),
      ["models/guanguanV1.pth", "models/imadaMio.pth", "models/noindex.pth"]
    );
    assert.equal(models[0].indexPath, "models/guanguanV1.index");
    assert.equal(models[1].indexPath, "models/imadaMio_v2.index");
    assert.equal(models[2].indexPath, "");
    assert.equal(models[1].sizeBytes, 4096);
    assert.equal(models[1].label, "imadaMio");
  } finally {
    cleanup();
  }
});

test("listRvcModels は存在しないディレクトリでも空を返す", () => {
  const { dir, cleanup } = createModelsDir();
  try {
    assert.deepEqual(listRvcModels(path.join(dir, "none")), []);
  } finally {
    cleanup();
  }
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npx tsc -p tsconfig.test.json
```

Expected: `error TS2305: Module '"../src/backend/services/modelCatalog"' has no exported member 'pickRvcIndex'` などで失敗する。

- [ ] **Step 3: 型と実装を追加する**

`src/shared/protocol.ts` の `WhisperModelOption` の直後に追加する。

```ts
/** RVC モデル候補（models/*.pth） */
export interface RvcModelOption {
  /** 設定へ保存するパス（プロジェクトルート基準・`/` 区切り） */
  path: string;
  /** 自動ペアリングで見つかった index（無ければ空文字） */
  indexPath: string;
  label: string;
  sizeBytes: number;
}
```

`ModelCatalog` の `llm` の直後に追加する。

```ts
  rvc: {
    enabled: boolean;
    current: { modelPath: string; indexPath: string };
    models: RvcModelOption[];
  };
  avatar: {
    enabled: boolean;
    current: string;
    models: AvatarModelInfo[];
  };
```

`ServerMessage` の union に追加する。

```ts
  | { type: "avatar_config"; avatar: AvatarConfigPayload }
```

`src/backend/services/modelCatalog.ts` の import に `RvcModelOption` を追加する。

```ts
import type {
  RvcModelOption,
  SherpaModelOption,
  SherpaModelTypeName,
  WhisperModelOption,
} from "../../shared/protocol";
```

`listWhisperModels()` の直後に追加する。

```ts
/**
 * `<name>.pth` に対応する index ファイル名を返す（無ければ空文字）。
 * 優先順: `<name>.index` → `<name>_v2.index` → `<name>*.index`（名前順）。
 */
export function pickRvcIndex(modelFileName: string, indexFileNames: string[]): string {
  const base = path.basename(modelFileName).replace(/\.pth$/i, "").toLowerCase();
  const indexes = indexFileNames.filter((name) => /\.index$/i.test(name));
  const exact = indexes.find((name) => name.toLowerCase() === `${base}.index`);
  if (exact) {
    return exact;
  }
  const v2 = indexes.find((name) => name.toLowerCase() === `${base}_v2.index`);
  if (v2) {
    return v2;
  }
  return (
    indexes
      .filter((name) => name.toLowerCase().startsWith(base) && name.toLowerCase().endsWith(".index"))
      .sort((a, b) => a.localeCompare(b))[0] ?? ""
  );
}

/** models/*.pth を列挙する（直下のみ。index は自動ペアリングする） */
export function listRvcModels(modelsDir: string, prefix = "models"): RvcModelOption[] {
  const files = readDir(modelsDir).filter((entry) => entry.isFile());
  const indexNames = files.filter((entry) => /\.index$/i.test(entry.name)).map((entry) => entry.name);

  return files
    .filter((entry) => /\.pth$/i.test(entry.name))
    .map((entry) => {
      const index = pickRvcIndex(entry.name, indexNames);
      return {
        path: joinPrefix(prefix, entry.name),
        indexPath: index ? joinPrefix(prefix, index) : "",
        label: entry.name.replace(/\.pth$/i, ""),
        sizeBytes: sizeOf(path.join(modelsDir, entry.name)),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/model-catalog.test.js
```

Expected: `# pass` が表示され、`model-catalog` の全テストが通る。

- [ ] **Step 5: コミットしない**

Global Constraints のとおり、この時点ではコミットしない。（将来コミットする場合のメッセージ案: `feat(models): RVC モデル一覧と index ペアリングを追加`）

---

### Task 2: RVC ワーカーへの事前ロード

**Files:**
- Modify: `src/backend/services/VoiceConversionService.ts`
- Test: `tests/voice-conversion.test.ts`

**Interfaces:**
- Produces:
  - `VoiceConversionService.preload(): Promise<void>`
  - deps に `preloadTimeoutMs?: number`（既定 5000）

- [ ] **Step 1: 失敗するテストを書く**

`tests/voice-conversion.test.ts` の末尾に追加する。

```ts
test("preload は /model に絶対パスを送る", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const server = await startStubServer((req, res, body) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/model");
    bodies.push(JSON.parse(body) as Record<string, unknown>);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, warm: false }));
  });
  const project = createTempProject({
    patch: {
      tts: {
        voice_conversion: {
          enabled: true,
          endpoint: `http://127.0.0.1:${server.port}`,
          model_path: "models/test.pth",
          index_path: "models/test.index",
        },
      },
    },
  });
  try {
    const service = new VoiceConversionService({ config: project.config });
    await service.preload();
    assert.deepEqual(bodies, [
      {
        model: path.resolve(project.rootDir, "models/test.pth"),
        index: path.resolve(project.rootDir, "models/test.index"),
      },
    ]);
  } finally {
    await server.close();
    project.cleanup();
  }
});

test("preload は無効時・endpoint 未設定時・モデル未設定時は通信しない", async () => {
  const patches = [
    { enabled: false, endpoint: "http://127.0.0.1:1", model_path: "models/test.pth" },
    { enabled: true, endpoint: "", model_path: "models/test.pth" },
    { enabled: true, endpoint: "http://127.0.0.1:1", model_path: "" },
  ];
  for (const patch of patches) {
    const project = createTempProject({
      patch: { tts: { voice_conversion: patch } },
    });
    try {
      let called = false;
      const service = new VoiceConversionService({
        config: project.config,
        fetchImpl: (async () => {
          called = true;
          throw new Error("呼ばれてはいけない");
        }) as typeof fetch,
      });
      await service.preload();
      assert.equal(called, false, JSON.stringify(patch));
    } finally {
      project.cleanup();
    }
  }
});

test("preload はワーカーが失敗したら throw する", async () => {
  const server = await startStubServer((_req, res) => {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "boom" }));
  });
  const project = createTempProject({
    patch: {
      tts: {
        voice_conversion: {
          enabled: true,
          endpoint: `http://127.0.0.1:${server.port}`,
          model_path: "models/test.pth",
        },
      },
    },
  });
  try {
    const service = new VoiceConversionService({ config: project.config });
    await assert.rejects(service.preload(), /\/model が 500/);
  } finally {
    await server.close();
    project.cleanup();
  }
});

test("preload はタイムアウトで throw する", async () => {
  const server = await startStubServer(() => {
    // 応答しない（タイムアウトを待つ）
  });
  const project = createTempProject({
    patch: {
      tts: {
        voice_conversion: {
          enabled: true,
          endpoint: `http://127.0.0.1:${server.port}`,
          model_path: "models/test.pth",
        },
      },
    },
  });
  try {
    const service = new VoiceConversionService({
      config: project.config,
      preloadTimeoutMs: 30,
    });
    await assert.rejects(service.preload(), /abort|timeout/i);
  } finally {
    await server.close();
    project.cleanup();
  }
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npx tsc -p tsconfig.test.json
```

Expected: `error TS2339: Property 'preload' does not exist on type 'VoiceConversionService'` などで失敗する。

- [ ] **Step 3: 実装を追加する**

`src/backend/services/VoiceConversionService.ts` の deps 型に追加する。

```ts
      /** テストで差し替える（既定はグローバルの fetch） */
      fetchImpl?: typeof fetch;
      /** 事前ロードのタイムアウト（既定 5000ms。テストで短縮する） */
      preloadTimeoutMs?: number;
```

`convert()` の直後に追加する。

```ts
  /**
   * モデル切替後に RVC ワーカーへ事前ロードを指示する。
   * ウォームアップは待たない（初回推論は次の発話時）。
   */
  async preload(): Promise<void> {
    const cfg = this.deps.config.getTTS().voice_conversion;
    if (!cfg.enabled || !cfg.endpoint.trim() || !cfg.model_path.trim()) {
      return;
    }
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    const response = await fetchImpl(`${cfg.endpoint.replace(/\/+$/, "")}/model`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.deps.config.resolvePath(cfg.model_path),
        index: this.deps.config.resolvePath(cfg.index_path),
      }),
      signal: AbortSignal.timeout(this.deps.preloadTimeoutMs ?? 5000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 160);
      throw new Error(`/model が ${response.status} を返しました: ${detail}`);
    }
  }
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/voice-conversion.test.js
```

Expected: `# pass` が表示され、`voice-conversion` の全テストが通る。

- [ ] **Step 5: コミットしない**

（将来のメッセージ案: `feat(tts): RVC ワーカーへの事前ロード API を追加`）

---

### Task 3: `GET /api/models` の拡張と `PUT /api/models/avatar|rvc`

**Files:**
- Modify: `src/backend/server/ApiRouter.ts`
- Modify: `src/backend/server/AppServer.ts`
- Modify: `src/backend/index.ts`
- Test: `tests/api-models-avatar-rvc.test.ts`

**Interfaces:**
- Consumes: `listRvcModels()` / `pickRvcIndex()`（Task 1）、`VoiceConversionService.preload()`（Task 2）
- Produces:
  - `ApiDeps.voiceConversion?: { preload(): Promise<void> }`
  - `AppServerDeps.voiceConversion?: { preload(): Promise<void> }`
  - `GET /api/models` に `rvc` / `avatar`
  - `PUT /api/models/avatar` / `PUT /api/models/rvc`（レスポンスは既存の `ModelUpdateResult`）

- [ ] **Step 1: 失敗するテストを書く**

`tests/api-models-avatar-rvc.test.ts` を新規作成する。

```ts
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import express from "express";
import type { ConversationPipeline } from "../src/backend/conversation/ConversationPipeline";
import type { AudioIO, LanguageModel } from "../src/backend/core/ports";
import type { CharacterService } from "../src/backend/services/CharacterService";
import type { ServiceMonitor } from "../src/backend/server/ServiceMonitor";
import { createApiRouter } from "../src/backend/server/ApiRouter";
import { createTempDir, createTempProject, type TempProject } from "./helpers/project";

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

interface ApiOptions {
  voiceConversion?: { preload(): Promise<void> };
}

async function createApi(
  project: TempProject,
  options: ApiOptions = {}
): Promise<{ base: string; close(): Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use(
    "/api",
    createApiRouter({
      config: project.config,
      pipeline: {
        getState: () => "idle",
        isBusy: false,
        getHistory: () => [],
        clearHistory: () => undefined,
        speak: async () => undefined,
      } as unknown as ConversationPipeline,
      audio: { listInputDevices: async () => [] } as unknown as AudioIO,
      llm: { listModels: async () => [] } as unknown as LanguageModel,
      character: {
        get: () => ({ name: "さくら", label: "テスト" }),
        reload: () => undefined,
      } as unknown as CharacterService,
      serviceMonitor: {
        refresh: async () => ({ llm: true, tts: true, stt: true }),
        current: { llm: true, tts: true, stt: true },
      } as unknown as ServiceMonitor,
      version: "0.0.0",
      startedAt: Date.now(),
      voiceConversion: options.voiceConversion,
    })
  );
  const server = http.createServer(app);
  const port = await listen(server);
  return {
    base: `http://127.0.0.1:${port}/api`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function seedModels(project: TempProject): void {
  const avatarDir = path.join(project.rootDir, "Live2DModels", "test");
  fs.mkdirSync(avatarDir, { recursive: true });
  fs.writeFileSync(
    path.join(avatarDir, "test.model3.json"),
    JSON.stringify({ FileReferences: { Moc: "test.moc3" } })
  );

  const modelsDir = path.join(project.rootDir, "models");
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.writeFileSync(path.join(modelsDir, "test.pth"), Buffer.alloc(16));
  fs.writeFileSync(path.join(modelsDir, "test_v2.index"), Buffer.alloc(8));
  fs.writeFileSync(path.join(modelsDir, "notes.txt"), "メモ");
}

async function putJson(
  base: string,
  pathName: string,
  body: unknown
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${base}${pathName}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

test("GET /api/models は RVC と Live2D の候補を返す", async () => {
  const project = createTempProject();
  seedModels(project);
  const api = await createApi(project);
  try {
    const response = await fetch(`${api.base}/models`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      rvc: { models: Array<{ path: string; indexPath: string }> };
      avatar: { models: Array<{ path: string }> };
    };
    assert.deepEqual(
      body.rvc.models.map((model) => model.path),
      ["models/test.pth"]
    );
    assert.equal(body.rvc.models[0].indexPath, "models/test_v2.index");
    assert.deepEqual(
      body.avatar.models.map((model) => model.path),
      ["Live2DModels/test/test.model3.json"]
    );
  } finally {
    await api.close();
    project.cleanup();
  }
});

test("PUT /api/models/avatar は一覧にあるモデルだけを保存する", async () => {
  const project = createTempProject();
  seedModels(project);
  const api = await createApi(project);
  try {
    const ok = await putJson(api.base, "/models/avatar", {
      enabled: true,
      modelPath: "Live2DModels/test/test.model3.json",
    });
    assert.equal(ok.status, 200);
    assert.equal(project.config.getAvatar().model_path, "Live2DModels/test/test.model3.json");
    assert.equal(project.config.getAvatar().enabled, true);

    const ng = await putJson(api.base, "/models/avatar", {
      enabled: true,
      modelPath: "Live2DModels/nope/nope.model3.json",
    });
    assert.equal(ng.status, 400);
    assert.equal(project.config.getAvatar().model_path, "Live2DModels/test/test.model3.json");

    const off = await putJson(api.base, "/models/avatar", { enabled: false });
    assert.equal(off.status, 200);
    assert.equal(project.config.getAvatar().enabled, false);
    assert.equal(project.config.getAvatar().model_path, "Live2DModels/test/test.model3.json");
  } finally {
    await api.close();
    project.cleanup();
  }
});

test("PUT /api/models/rvc は index を自動ペアリングして保存し、事前ロードする", async () => {
  const project = createTempProject();
  seedModels(project);
  let preloaded = 0;
  const api = await createApi(project, {
    voiceConversion: {
      preload: async () => {
        preloaded += 1;
      },
    },
  });
  try {
    const response = await putJson(api.base, "/models/rvc", {
      enabled: true,
      modelPath: "models/test.pth",
    });
    assert.equal(response.status, 200);
    const cfg = project.config.getTTS().voice_conversion;
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.model_path, "models/test.pth");
    assert.equal(cfg.index_path, "models/test_v2.index");
    assert.equal(preloaded, 1);
  } finally {
    await api.close();
    project.cleanup();
  }
});

test("PUT /api/models/rvc は models/ 外・.pth 以外・存在しないパスを拒否する", async () => {
  const project = createTempProject();
  seedModels(project);
  const outside = createTempDir("sumika-outside-");
  fs.writeFileSync(path.join(outside.dir, "evil.pth"), Buffer.alloc(8));
  const api = await createApi(project);
  try {
    const candidates = [
      path.join(outside.dir, "evil.pth"),
      "models/notes.txt",
      "models/missing.pth",
    ];
    for (const modelPath of candidates) {
      const response = await putJson(api.base, "/models/rvc", { enabled: true, modelPath });
      assert.equal(response.status, 400, modelPath);
    }
    assert.equal(project.config.getTTS().voice_conversion.model_path, "models/imadaMio.pth");
  } finally {
    await api.close();
    outside.cleanup();
    project.cleanup();
  }
});

test("PUT /api/models/rvc の enabled=false はパスを保持する", async () => {
  const project = createTempProject({
    patch: { tts: { voice_conversion: { model_path: "models/imadaMio.pth" } } },
  });
  const api = await createApi(project);
  try {
    const response = await putJson(api.base, "/models/rvc", { enabled: false });
    assert.equal(response.status, 200);
    assert.equal(project.config.getTTS().voice_conversion.enabled, false);
    assert.equal(project.config.getTTS().voice_conversion.model_path, "models/imadaMio.pth");
  } finally {
    await api.close();
    project.cleanup();
  }
});

test("事前ロードの失敗は 200 + warnings になる", async () => {
  const project = createTempProject();
  seedModels(project);
  const api = await createApi(project, {
    voiceConversion: {
      preload: async () => {
        throw new Error("down");
      },
    },
  });
  try {
    const response = await putJson(api.base, "/models/rvc", {
      enabled: true,
      modelPath: "models/test.pth",
    });
    assert.equal(response.status, 200);
    const warnings = response.body.warnings as string[];
    assert.ok(
      warnings.some((warning) => warning.includes("事前ロードに失敗")),
      warnings.join(" / ")
    );
  } finally {
    await api.close();
    project.cleanup();
  }
});

test("enabled が boolean でなければ 400", async () => {
  const project = createTempProject();
  const api = await createApi(project);
  try {
    const avatar = await putJson(api.base, "/models/avatar", { enabled: "yes" });
    assert.equal(avatar.status, 400);
    const rvc = await putJson(api.base, "/models/rvc", {});
    assert.equal(rvc.status, 400);
  } finally {
    await api.close();
    project.cleanup();
  }
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npx tsc -p tsconfig.test.json
```

Expected: `Property 'voiceConversion' does not exist` または `PUT /api/models/avatar` が 404 で失敗する。

- [ ] **Step 3: 実装を追加する**

`src/backend/server/AppServer.ts` の `AppServerDeps` に追加する。

```ts
  /** RVC の事前ロード（モデル切替 API 用） */
  voiceConversion?: { preload(): Promise<void> };
```

`createApiRouter({ ... })` の呼び出しに追加する。

```ts
        voiceConversion: deps.voiceConversion,
```

`src/backend/server/ApiRouter.ts` の import を次のように変更する。

```ts
import { toUrlPath } from "../../shared/avatar/modelCatalog";
import { listAvatarModels } from "../services/avatarCatalog";
import {
  listRvcModels,
  listSherpaModels,
  listWhisperModels,
  llmModelMissingMessage,
  pickLlmModel,
  pickRvcIndex,
} from "../services/modelCatalog";
```

`ApiDeps` に追加する。

```ts
  /** RVC の事前ロード（未指定なら呼ばない。テスト用） */
  voiceConversion?: { preload(): Promise<void> };
```

`toConfigPath()` の下に追加する。

```ts
/** `target` が `dir` の実体パス配下にあるか（シンボリックリンク経由の脱出も防ぐ） */
function isInsideDir(dir: string, target: string): boolean {
  const relative = path.relative(fs.realpathSync(dir), fs.realpathSync(target));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}
```

`GET /models` の `const catalog: ModelCatalog = { ... }` を次の形に変更する（`stt` / `llm` は既存のまま）。

```ts
      const ttsConfig = deps.config.getTTS();
      const avatarConfig = deps.config.getAvatar();
      const catalog: ModelCatalog = {
        stt: {
          engine: sttConfig.engine,
          current: {
            modelPath: sttConfig.model_path,
            sherpaModelDir: sttConfig.sherpa_model_dir,
            sherpaModelType: sttConfig.sherpa_model_type,
          },
          whisper: listWhisperModels(modelsDir),
          sherpa: listSherpaModels(modelsDir),
        },
        llm: {
          model: deps.config.getLLM().model,
          models: llmModels,
          available: llmAvailable,
        },
        rvc: {
          enabled: ttsConfig.voice_conversion.enabled,
          current: {
            modelPath: ttsConfig.voice_conversion.model_path,
            indexPath: ttsConfig.voice_conversion.index_path,
          },
          models: listRvcModels(modelsDir),
        },
        avatar: {
          enabled: avatarConfig.enabled,
          current: avatarConfig.model_path,
          models: listAvatarModels(deps.config.rootDir),
        },
      };
```

`PUT /models/stt` の直後に、2 つのハンドラを追加する。

```ts
  /**
   * Live2D モデルの切り替え。
   * 一覧（`listAvatarModels`）に一致するパスだけ許可する。
   */
  router.put("/models/avatar", (req, res) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== "boolean") {
      res.status(400).json({ error: "enabled は true / false を指定してください" });
      return;
    }

    if (!enabled) {
      deps.config.update({ avatar: { enabled: false } });
      const result: ModelUpdateResult = {
        ok: true,
        warnings: [...deps.config.getWarnings()],
        services: deps.serviceMonitor.current,
        message: "Live2D の表示を止めました",
      };
      logger.info(result.message);
      res.json(result);
      return;
    }

    const current = deps.config.getAvatar();
    const requested =
      typeof req.body?.modelPath === "string" && req.body.modelPath.trim()
        ? req.body.modelPath.trim()
        : current.model_path;
    const normalized = toUrlPath(requested);
    const matched = listAvatarModels(deps.config.rootDir).find(
      (model) => model.path === normalized
    );
    if (!matched) {
      res.status(400).json({
        error: `Live2D モデルが見つかりません: ${requested || "(未設定)"}（Live2DModels/ を確認してください）`,
      });
      return;
    }

    deps.config.update({ avatar: { enabled: true, model_path: matched.path } });
    const result: ModelUpdateResult = {
      ok: true,
      warnings: [...deps.config.getWarnings()],
      services: deps.serviceMonitor.current,
      message: `見た目を ${matched.label} に切り替えました`,
    };
    logger.info(result.message);
    res.json(result);
  });

  /**
   * RVC モデルの切り替え。
   * `.pth` だけを選ばせ、index は自動ペアリングする。`models/` 配下だけ許可する。
   */
  router.put(
    "/models/rvc",
    asyncHandler(async (req, res) => {
      const enabled = req.body?.enabled;
      if (typeof enabled !== "boolean") {
        res.status(400).json({ error: "enabled は true / false を指定してください" });
        return;
      }

      if (!enabled) {
        deps.config.update({ tts: { voice_conversion: { enabled: false } } });
        const services = await deps.serviceMonitor.refresh();
        const result: ModelUpdateResult = {
          ok: true,
          warnings: [...deps.config.getWarnings()],
          services,
          message: "声質変換をオフにしました",
        };
        logger.info(result.message);
        res.json(result);
        return;
      }

      const current = deps.config.getTTS().voice_conversion;
      const requested =
        typeof req.body?.modelPath === "string" && req.body.modelPath.trim()
          ? req.body.modelPath.trim()
          : current.model_path;
      if (!requested) {
        res.status(400).json({ error: "modelPath は必須です（models/*.pth を指定してください）" });
        return;
      }
      if (!/\.pth$/i.test(requested)) {
        res.status(400).json({ error: `RVC モデルは .pth を指定してください: ${requested}` });
        return;
      }

      const modelsDir = deps.config.resolvePath("models");
      const absolute = deps.config.resolvePath(requested);
      if (!fs.existsSync(absolute)) {
        res.status(400).json({ error: `RVC モデルが見つかりません: ${requested}` });
        return;
      }
      if (!fs.existsSync(modelsDir) || !isInsideDir(modelsDir, absolute)) {
        res.status(400).json({ error: `RVC モデルは models/ 配下に置いてください: ${requested}` });
        return;
      }

      const indexNames = fs
        .readdirSync(modelsDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.index$/i.test(entry.name))
        .map((entry) => entry.name);
      const paired = pickRvcIndex(path.basename(absolute), indexNames);
      const modelPath = toConfigPath(path.relative(deps.config.rootDir, absolute));
      const indexPath = paired
        ? toConfigPath(path.relative(deps.config.rootDir, path.join(modelsDir, paired)))
        : "";

      deps.config.update({
        tts: {
          voice_conversion: { enabled: true, model_path: modelPath, index_path: indexPath },
        },
      });

      const warnings = [...deps.config.getWarnings()];
      if (!paired) {
        warnings.push("index が見つかりません（index_rate は効きません）");
      }
      if (deps.pipeline.isBusy) {
        warnings.push("進行中の読み上げの途中から新しい声になる場合があります");
      }
      if (deps.voiceConversion) {
        try {
          await deps.voiceConversion.preload();
        } catch (error) {
          warnings.push(
            `RVC ワーカーの事前ロードに失敗しました（次の発話で再試行します）: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }

      const services = await deps.serviceMonitor.refresh();
      const label = path.basename(absolute).replace(/\.pth$/i, "");
      const result: ModelUpdateResult = {
        ok: true,
        warnings,
        services,
        message: `声を ${label} に切り替えました（次の発話から）`,
      };
      logger.info(result.message);
      res.json(result);
    })
  );
```

`src/backend/index.ts` の `new AppServer({ ... })` に `voiceConversion` を追加する。

```ts
    voiceConversion,
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/api-models-avatar-rvc.test.js
node --test --test-timeout=30000 dist-test/tests/api-models-stt.test.js
```

Expected: 新規テストが通り、既存の STT API テストも通る。

- [ ] **Step 5: コミットしない**

（将来のメッセージ案: `feat(api): Live2D / RVC モデルの切替 API を追加`）

---

### Task 4: `avatar_config` の配信（AppServer）

**Files:**
- Modify: `src/backend/server/AppServer.ts`
- Test: `tests/app-server.test.ts`

**Interfaces:**
- Consumes: `ServerMessage` の `avatar_config`（Task 1）
- Produces: `avatar` 設定が変わると全クライアントへ `{ type: "avatar_config", avatar }` を配信する

- [ ] **Step 1: 失敗するテストを書く**

`tests/app-server.test.ts` の末尾に追加する。

```ts
test("avatar 設定の変更は avatar_config を配信する", async () => {
  const project = createTempProject({ copyConfig: true });
  fs.mkdirSync(path.join(project.rootDir, "Live2DModels", "test"), { recursive: true });
  fs.writeFileSync(
    path.join(project.rootDir, "Live2DModels", "test", "test.model3.json"),
    JSON.stringify({ FileReferences: { Moc: "test.moc3" } }),
    "utf-8"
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
      body: JSON.stringify({ avatar: { model_path: "Live2DModels/test/test.model3.json" } }),
    });
    assert.equal(response.status, 200);

    const notified = await waitFor(
      () => messages.find((message) => message.type === "avatar_config"),
      "avatar_config の受信"
    );
    const avatar = notified.avatar as { renderer: string; modelUrl: string };
    assert.equal(avatar.renderer, "live2d");
    assert.equal(avatar.modelUrl, "/Live2DModels/test/test.model3.json");

    const before = messages.filter((message) => message.type === "avatar_config").length;
    const other = await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audio: { silence_threshold: 0.03 } }),
    });
    assert.equal(other.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      messages.filter((message) => message.type === "avatar_config").length,
      before,
      "avatar 以外の変更では配信しない"
    );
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
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/app-server.test.js
```

Expected: `avatar_config` が届かずタイムアウトする。

- [ ] **Step 3: 実装を追加する**

`src/backend/server/AppServer.ts` の import に追加する。

```ts
import type { AvatarModelInfo } from "../../shared/avatar/modelCatalog";
import { listAvatarModels } from "../services/avatarCatalog";
import { buildAvatarPayload } from "./avatarPayload";
```

クラスのフィールドに追加する。

```ts
  /** アバター設定の変化検出用 */
  private lastAvatar = "";
  private offAvatar: (() => void) | null = null;
```

`start()` の言語の購読（`this.offConfig = this.deps.config.onChange(...)`）の直後に追加する。

```ts
    // Live2D の切替は全クライアントへ配る（再接続なしで再マウントする）
    this.lastAvatar = JSON.stringify(this.deps.config.getAvatar());
    this.offAvatar = this.deps.config.onChange(() => {
      const signature = JSON.stringify(this.deps.config.getAvatar());
      if (signature === this.lastAvatar) {
        return;
      }
      this.lastAvatar = signature;
      setImmediate(() => {
        try {
          this.broadcast({
            type: "avatar_config",
            avatar: buildAvatarPayload(this.deps.config.getAvatar(), this.avatarModels()),
          });
        } catch (error) {
          this.logger.error("アバター設定の通知に失敗しました", error);
        }
      });
    });
```

`stop()` に追加する。

```ts
    this.offAvatar?.();
    this.offAvatar = null;
```

クラス内（`notifyLanguage()` の近く）に追加する。

```ts
  /** アバターのモデル候補（失敗しても配信は続ける） */
  private avatarModels(): AvatarModelInfo[] {
    try {
      return listAvatarModels(this.deps.config.rootDir);
    } catch (error) {
      this.logger.warn("アバターモデルの列挙に失敗しました", error);
      return [];
    }
  }
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/app-server.test.js
```

Expected: `avatar_config` の配信テストが通る。

- [ ] **Step 5: コミットしない**

（将来のメッセージ案: `feat(server): Live2D の切替を avatar_config で配信`）

---

### Task 5: ドロワーの「見た目・声」UI

**Files:**
- Create: `src/frontend/api.ts`
- Create: `src/frontend/CharacterPanel.ts`
- Modify: `src/frontend/index.html`
- Modify: `src/frontend/ChatView.ts`
- Modify: `src/frontend/MenuDrawer.ts`
- Modify: `src/frontend/SettingsPanel.ts`
- Modify: `src/frontend/app.ts`
- Test: `tests/frontend-script.test.ts`

**Interfaces:**
- Consumes: `ModelCatalog` / `ModelUpdateResult`（Task 1）
- Produces:
  - `requestJson<T>(method: "GET" | "PUT", path: string, body?: unknown): Promise<T>`
  - `CharacterPanel`（`bind()` / `load(force?)` / `refresh()`）
  - `MenuDrawer.onOpen(handler: () => void)`
  - `ChatView.setCharacterModelNote(text: string | null)`

- [ ] **Step 1: 失敗するテストを書く**

`tests/frontend-script.test.ts` の `ELEMENT_IDS` に追加する。

```ts
  "avatarModel",
  "voiceModel",
  "characterModelNote",
```

`CATALOG` の `llm` の直後に追加する。

```ts
  rvc: {
    enabled: true,
    current: { modelPath: "models/imadaMio.pth", indexPath: "models/imadaMio_v2.index" },
    models: [
      {
        path: "models/imadaMio.pth",
        indexPath: "models/imadaMio_v2.index",
        label: "imadaMio",
        sizeBytes: 1024,
      },
      {
        path: "models/sachiyo-voice.pth",
        indexPath: "models/sachiyo-voice_v2.index",
        label: "sachiyo-voice",
        sizeBytes: 2048,
      },
    ],
  },
  avatar: {
    enabled: true,
    current: "Live2DModels/hiyori_vts/hiyori.model3.json",
    models: [
      {
        path: "Live2DModels/hiyori_vts/hiyori.model3.json",
        url: "/Live2DModels/hiyori_vts/hiyori.model3.json",
        label: "hiyori_vts",
        expressions: [],
        motions: ["Idle", "M01"],
      },
      {
        path: "Live2DModels/sachii_face2/sachii_face2.model3.json",
        url: "/Live2DModels/sachii_face2/sachii_face2.model3.json",
        label: "sachii_face2",
        expressions: [],
        motions: [],
      },
    ],
  },
```

末尾に追加する。

```ts
test("ドロワーを開くと Live2D / RVC の現在値がセレクトへ入る", async () => {
  const { elements, ws, fetchCalls } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });

  elements.get("btnMenu")!.trigger("click");
  await flush();
  await flush();

  assert.equal(
    fetchCalls.some((call) => call.method === "GET" && call.path === "/api/models"),
    true,
    "一覧はドロワーを開いたときに取得する"
  );
  assert.equal(elements.get("avatarModel")!.value, CATALOG.avatar.current);
  assert.equal(elements.get("voiceModel")!.value, CATALOG.rvc.current.modelPath);
});

test("Live2D の変更で PUT /api/models/avatar が送られる", async () => {
  const { elements, ws, fetchCalls } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });
  elements.get("btnMenu")!.trigger("click");
  await flush();

  elements.get("avatarModel")!.value =
    "Live2DModels/sachii_face2/sachii_face2.model3.json";
  elements.get("avatarModel")!.trigger("change");
  await flush();
  await flush();

  const put = fetchCalls.find(
    (call) => call.method === "PUT" && call.path === "/api/models/avatar"
  );
  assert.deepEqual(put?.body, {
    enabled: true,
    modelPath: "Live2DModels/sachii_face2/sachii_face2.model3.json",
  });
});

test("（表示しない）を選ぶと enabled=false が送られる", async () => {
  const { elements, ws, fetchCalls } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });
  elements.get("btnMenu")!.trigger("click");
  await flush();

  elements.get("avatarModel")!.value = "";
  elements.get("avatarModel")!.trigger("change");
  await flush();
  await flush();

  const put = fetchCalls.find(
    (call) => call.method === "PUT" && call.path === "/api/models/avatar"
  );
  assert.deepEqual(put?.body, { enabled: false });
});

test("声（RVC）の変更で PUT /api/models/rvc が送られる", async () => {
  const { elements, ws, fetchCalls } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });
  elements.get("btnMenu")!.trigger("click");
  await flush();

  elements.get("voiceModel")!.value = "models/sachiyo-voice.pth";
  elements.get("voiceModel")!.trigger("change");
  await flush();
  await flush();

  const put = fetchCalls.find(
    (call) => call.method === "PUT" && call.path === "/api/models/rvc"
  );
  assert.deepEqual(put?.body, {
    enabled: true,
    modelPath: "models/sachiyo-voice.pth",
  });
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run build
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/frontend-script.test.js
```

Expected: `index.html に無い id: avatarModel, voiceModel, characterModelNote` などで失敗する。

- [ ] **Step 3: 実装を追加する**

`src/frontend/api.ts` を新規作成する。

```ts
/**
 * モデル設定 API の共通クライアント。
 * 失敗時はサーバーの `error` 文言を投げる。
 */
export async function requestJson<T>(
  method: "GET" | "PUT",
  path: string,
  body?: unknown
): Promise<T> {
  if (typeof fetch !== "function") {
    throw new Error(
      "この環境ではモデル設定を取得できません（start.bat で起動して、表示された URL を開いてください）"
    );
  }
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed: unknown = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(
        `${path} が見つかりません。起動中のサーバーが古いままの可能性があります（アプリを再起動してください）`
      );
    }
    const message = (parsed as { error?: string } | null)?.error;
    throw new Error(message ?? `${path} が ${response.status} を返しました`);
  }
  return parsed as T;
}
```

`src/frontend/SettingsPanel.ts` の import に追加する。

```ts
import { requestJson } from "./api";
```

`SettingsPanel.ts` からローカルの `requestJson` 関数（コメント `/** JSON リクエスト。失敗時はサーバーの error 文言を投げる */` から関数末尾まで）を削除する。

`src/frontend/CharacterPanel.ts` を新規作成する。

```ts
import type { ModelCatalog, ModelUpdateResult } from "../shared/protocol";
import { errorText } from "../shared/errorText";
import { requestJson } from "./api";
import type { ChatView } from "./ChatView";

/**
 * ドロワーの「見た目・声」（Live2D / RVC）セレクト。
 *
 * - 一覧はドロワーを開いたときに初回だけ取得する（起動時の Ollama 呼び出しを増やさない）
 * - 変更は即時保存（`PUT /api/models/avatar|rvc`）。結果と warnings を注記に出す
 */
export class CharacterPanel {
  private catalog: ModelCatalog | null = null;
  private loading = false;
  private loaded = false;
  private warnings: string[] = [];

  constructor(private readonly view: ChatView) {}

  bind(): void {
    this.view.avatarModel.addEventListener("change", () => void this.applyAvatar());
    this.view.voiceModel.addEventListener("change", () => void this.applyRvc());
  }

  /** 一覧を取得してセレクトへ反映する（force=false なら初回だけ） */
  async load(force = false): Promise<void> {
    if (this.loading || (this.loaded && !force)) {
      return;
    }
    this.loading = true;
    try {
      this.catalog = await requestJson<ModelCatalog>("GET", "/api/models");
      this.loaded = true;
      this.render();
    } catch (error) {
      this.view.showToast(`モデル一覧を取得できませんでした: ${errorText(error)}`, "error");
    } finally {
      this.loading = false;
    }
  }

  /** 別タブの切替（avatar_config）を受けたときに、開いているパネルだけ追従する */
  refresh(): void {
    if (this.loaded) {
      void this.load(true);
    }
  }

  private render(): void {
    const catalog = this.catalog;
    if (!catalog) {
      return;
    }
    const view = this.view;

    const avatarModels = catalog.avatar?.models ?? [];
    const avatarCurrent = catalog.avatar?.current ?? "";
    const avatarOptions = [{ value: "", label: "（表示しない）" }];
    for (const model of avatarModels) {
      avatarOptions.push({
        value: model.path,
        label:
          model.path === avatarCurrent && catalog.avatar?.enabled
            ? `${model.label}（使用中）`
            : model.label,
      });
    }
    view.setSelectOptions(
      view.avatarModel,
      avatarOptions,
      catalog.avatar?.enabled ? avatarCurrent : ""
    );

    const rvcModels = catalog.rvc?.models ?? [];
    const rvcCurrent = catalog.rvc?.current?.modelPath ?? "";
    const rvcOptions = [{ value: "", label: "（声質変換なし）" }];
    for (const model of rvcModels) {
      const index = model.indexPath
        ? `index: ${model.indexPath.split("/").pop()}`
        : "index なし";
      rvcOptions.push({ value: model.path, label: `${model.label}（${index}）` });
    }
    view.setSelectOptions(
      view.voiceModel,
      rvcOptions,
      catalog.rvc?.enabled ? rvcCurrent : ""
    );

    view.setCharacterModelNote(this.buildNote());
  }

  private buildNote(): string | null {
    const catalog = this.catalog;
    if (!catalog) {
      return null;
    }
    const notes = [...this.warnings];
    const avatarModels = catalog.avatar?.models ?? [];
    const rvcModels = catalog.rvc?.models ?? [];

    if (avatarModels.length === 0) {
      notes.push("Live2D モデルがありません（Live2DModels/ に配置してください）");
    }
    if (rvcModels.length === 0) {
      notes.push("RVC モデルがありません（models/*.pth を配置してください）");
    }

    const avatar = avatarModels.find((model) => model.path === this.view.avatarModel.value);
    if (avatar && avatar.expressions.length === 0 && avatar.motions.length === 0) {
      notes.push("このモデルは表情・モーションの定義がありません（口パクは動きます）");
    }

    const rvc = rvcModels.find((model) => model.path === this.view.voiceModel.value);
    if (rvc && !rvc.indexPath) {
      notes.push("index が見つかりません（index_rate は効きません）");
    }

    return notes.length > 0 ? notes.join(" / ") : null;
  }

  private async applyAvatar(): Promise<void> {
    const value = this.view.avatarModel.value;
    await this.send(
      "/api/models/avatar",
      value ? { enabled: true, modelPath: value } : { enabled: false },
      value ? "見た目を切り替えています…" : "表示を止めています…"
    );
  }

  private async applyRvc(): Promise<void> {
    const value = this.view.voiceModel.value;
    await this.send(
      "/api/models/rvc",
      value ? { enabled: true, modelPath: value } : { enabled: false },
      value ? "声を切り替えています…" : "声質変換を止めています…"
    );
  }

  private async send(path: string, body: unknown, pendingNote: string): Promise<void> {
    const view = this.view;
    view.avatarModel.disabled = true;
    view.voiceModel.disabled = true;
    this.warnings = [];
    view.setCharacterModelNote(pendingNote);
    try {
      const result = await requestJson<ModelUpdateResult>("PUT", path, body);
      this.warnings = result.warnings;
      view.showToast(result.message, "info");
      await this.load(true);
    } catch (error) {
      view.showToast(errorText(error), "error");
      await this.load(true);
    } finally {
      view.avatarModel.disabled = false;
      view.voiceModel.disabled = false;
    }
  }
}
```

`src/frontend/index.html` の音声入力セクション（`</section>` の直後、`⚙️ モデル設定` の前）に追加する。

```html
      <section class="menu-section">
        <h2>見た目・声</h2>
        <div class="settings-row">
          <label for="avatarModel">Live2D</label>
          <select id="avatarModel" aria-label="Live2D モデル"></select>
        </div>
        <div class="settings-row">
          <label for="voiceModel">声（RVC）</label>
          <select id="voiceModel" aria-label="声質変換モデル"></select>
        </div>
        <div id="characterModelNote" class="settings-note hidden"></div>
      </section>
```

`src/frontend/ChatView.ts` の DOM フィールドに追加する。

```ts
  readonly avatarModel = must<HTMLSelectElement>("avatarModel");
  readonly voiceModel = must<HTMLSelectElement>("voiceModel");
  readonly characterModelNote = must<HTMLElement>("characterModelNote");
```

`setSettingsNote()` の直後に追加する。

```ts
  /** 「見た目・声」の補足・警告（null で非表示） */
  setCharacterModelNote(text: string | null): void {
    this.characterModelNote.textContent = text ?? "";
    this.characterModelNote.className = text ? "settings-note" : "settings-note hidden";
  }
```

`src/frontend/MenuDrawer.ts` に追加する。

```ts
  private openHandler: (() => void) | null = null;

  /** ドロワーを開いたときの処理（初回のモデル一覧取得など） */
  onOpen(handler: () => void): void {
    this.openHandler = handler;
  }
```

`show()` の `this.btnClose.focus();` の直後に追加する。

```ts
    this.openHandler?.();
```

`src/frontend/app.ts` の import に追加する。

```ts
import { CharacterPanel } from "./CharacterPanel";
```

クラスのフィールドに追加する。

```ts
  /** ドロワーの「見た目・声」（Live2D / RVC） */
  private readonly characterPanel = new CharacterPanel(this.view);
```

`start()` の `this.settings.bind();` の直後に追加する。

```ts
    this.characterPanel.bind();
    this.menu.onOpen(() => void this.characterPanel.load());
```

- [ ] **Step 4: テストが通ることを確認する**

Run:

```powershell
npm run build
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/frontend-script.test.js
```

Expected: `frontend-script` の全テストが通る。

- [ ] **Step 5: コミットしない**

（将来のメッセージ案: `feat(ui): ドロワーに Live2D / RVC モデル選択を追加`）

---

### Task 6: `avatar_config` の受信と即時リマウント

**Files:**
- Modify: `src/frontend/avatar/AvatarStage.ts`
- Modify: `src/frontend/StageView.ts`
- Modify: `src/frontend/app.ts`
- Test: `tests/frontend-script.test.ts`

**Interfaces:**
- Consumes: `avatar_config`（Task 1）、`CharacterPanel.refresh()`（Task 5）
- Produces:
  - `AvatarStage.mount(): Promise<"live2d" | "sprite" | "none">`
  - `StageView.mountAvatar(): Promise<"live2d" | "sprite" | "none">`
  - `app.ts` が `avatar_config` で再マウントし、Live2D 失敗時にトーストする

- [ ] **Step 1: 失敗するテストを書く**

`tests/frontend-script.test.ts` の末尾に追加する。

```ts
test("avatar_config を受信するとアバターを再マウントする", async () => {
  const { elements, ws } = bootApp();
  ws?.onopen?.();
  ws?.onmessage?.({ data: JSON.stringify(HELLO) });
  await flush(); // hello の sprite マウントを完了させる

  const stage = elements.get("stage")!;
  const before = stage.children.length;
  assert.ok(before > 0, "hello で立ち絵がマウントされている");

  ws?.onmessage?.({
    data: JSON.stringify({
      type: "avatar_config",
      avatar: { ...HELLO.avatar, renderer: "sprite", modelUrl: "" },
    }),
  });
  await flush();

  assert.equal(stage.children.length, before + 1, "再マウントで新しい立ち絵が追加される");
});
```

- [ ] **Step 2: テストが失敗することを確認する**

Run:

```powershell
npm run build
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/frontend-script.test.js
```

Expected: `AssertionError` で `stage.children.length` が増えず失敗する（`avatar_config` が未処理のため）。

- [ ] **Step 3: 実装を追加する**

`src/frontend/avatar/AvatarStage.ts` を次の内容に置き換える。

```ts
import type { AvatarConfigPayload } from "../../shared/protocol";
import { Live2DRenderer } from "./Live2DRenderer";
import { NullRenderer } from "./NullRenderer";
import { SpriteRenderer } from "./SpriteRenderer";
import type { AvatarRenderer } from "./types";

export type AvatarRendererName = "live2d" | "sprite" | "none";

/**
 * 設定に応じてレンダラを選ぶ。
 * Live2D は pixi / Cubism Core / モデルが揃っているときだけ使い、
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

  setExpression(name: string | null): void {
    this.renderer.setExpression(name);
  }

  playMotion(group: string, index?: number): void {
    this.renderer.playMotion(group, index);
  }

  destroy(): void {
    this.generation += 1;
    this.renderer.destroy();
    this.renderer = new NullRenderer();
  }
}
```

`src/frontend/StageView.ts` の import に追加する。

```ts
import type { AvatarRendererName } from "./avatar/AvatarStage";
```

`mountAvatar()` を次の内容に変更する。

```ts
  async mountAvatar(config: AvatarConfigPayload): Promise<AvatarRendererName> {
    this.stageEl.style.setProperty?.("--stage-background", toBackground(config.background));
    // チャットのみの表示ではアバターは見えないため、Live2D のランタイム（pixi）を読み込まない
    if (this.mode === "chat") {
      return "none";
    }
    const used = await this.avatar.mount(this.stageEl, config);
    const empty = used === "none";
    // studio は背景とキャラ情報を残す（アバター無しのフォールバック）
    this.stageEl.classList.toggle("hidden", empty && this.mode !== "studio");
    return used;
  }
```

`src/frontend/app.ts` の import に追加する。

```ts
import type { AvatarConfigPayload } from "../shared/protocol";
```

`handleMessage()` の `case "language":` の直後に追加する。

```ts
      case "avatar_config":
        void this.mountAvatar(message.avatar);
        this.characterPanel.refresh();
        break;
```

`applyHello()` の `if (hello.avatar) { ... }` を次のように変更する。

```ts
    if (hello.avatar) {
      void this.mountAvatar(hello.avatar);
    }
```

`applyHello()` の近くにメソッドを追加する。

```ts
  /** アバターをマウントし、Live2D が使えなかったときだけ知らせる */
  private async mountAvatar(avatar: AvatarConfigPayload): Promise<void> {
    const used = await this.stage.mountAvatar(avatar);
    if (avatar.renderer === "live2d" && used === "sprite") {
      this.view.showToast(
        "この Live2D モデルは表示できませんでした（立ち絵に切り替えました）",
        "error"
      );
    }
  }
```

- [ ] **Step 4: テストと型チェックが通ることを確認する**

Run:

```powershell
npm run build
npx tsc -p tsconfig.test.json
node --test --test-timeout=30000 dist-test/tests/frontend-script.test.js
```

Expected: `frontend-script` の全テストが通る。

- [ ] **Step 5: 手動で確認する**

Run:

```powershell
.\start.bat
```

ブラウザで `http://localhost:3000/` を開き、ハンバーガーメニューから:

1. Live2D を `hiyori_vts` から `sachii_face2` に変更 → 再接続なしで表示が変わる
2. `sachii_face`（moc3 v6）を選ぶ → CSS 立ち絵 + エラートースト
3. 別タブを開いて同じ操作 → 両方のタブが切り替わる
4. `?mode=chat` で開いたタブではアバターを読み込まず、トーストも出ない

- [ ] **Step 6: コミットしない**

（将来のメッセージ案: `feat(avatar): avatar_config で Live2D を即時切替`）

---

### Task 7: ドキュメント更新と最終検証

**Files:**
- Modify: `README.md`
- Modify: `docs/REDESIGN.md`
- Modify: `docs/RVC_PLAN.md`
- Modify: `AGENTS.md`
- Modify: `docs/TODO.md`

- [ ] **Step 1: README を更新する**

`README.md` の機能一覧（`- **設定メニュー（ハンバーガーメニューの ⚙️ モデル設定）**` の段落）を次のように変更する。

```md
- **設定メニュー（ハンバーガーメニュー）**: **LLM モデル**（Ollama の導入済み一覧）、
  **STT のエンジン／モデル**（whisper の `*.bin` / sherpa のモデル一式）、
  **Live2D モデル**（`Live2DModels/` / `live2d-models/`）、**声（RVC）**（`models/*.pth`）を切り替えられる。
  再起動不要（Live2D は即時、RVC・LLM・STT は次の発話から有効）
```

`README.md` の「ハンバーガーメニューから切り替える（⚙️ モデル設定）」の表に次の行を追加する。

```md
| Live2D | `Live2DModels/` / `live2d-models/` のモデル（`GET /api/models` の `avatar`） | 即時（全タブへ `avatar_config` を配信） |
| 声（RVC） | `models/*.pth`（index は自動ペアリング。`GET /api/models` の `rvc`） | 次の発話から（RVC ワーカーへ事前ロード） |
```

同じ節の箇条書きに追加する。

```md
- Live2D は `PUT /api/models/avatar`、RVC は `PUT /api/models/rvc` で切り替えます。どちらも `config/settings.toml` に保存されます
- `.pth` を選ぶと index は `<name>.index` → `<name>_v2.index` → `<name>*.index` の順で自動的に決まります。index が無くても動作します（`index_rate` は効きません）
- Live2D の読み込みに失敗したモデル（moc3 v6 など）は CSS 立ち絵へフォールバックし、トーストで知らせます
- RVC ワーカーが停止していても設定は保存され、次の発話では素の声で読み上げます
```

「トラブルシュート」の「設定が効かない」の行を次のように変更する。

```md
| 設定が効かない | ハンバーガーメニューの「⚙️ モデル設定」/「見た目・声」で切り替えたモデルは即時反映（Live2D は即時、RVC・STT・LLM は次の発話から）。手で `settings.toml` を編集した場合は `POST /api/config/reload` または再起動 |
```

- [ ] **Step 2: `docs/REDESIGN.md` を更新する**

「13.3 アバター情報」の箇条書きに追加する。

```md
- Live2D / RVC のモデル切替はハンバーガーメニューの「見た目・声」から行う。
  Live2D は `PUT /api/models/avatar` → `AppServer` が `avatar_config` を全クライアントへ配信し、
  `AvatarStage` が世代番号付きで再マウントする。RVC は `PUT /api/models/rvc` →
  `tts.voice_conversion` を保存し、`.pth` から index を自動ペアリングする（`models/` 配下のみ）。
```

- [ ] **Step 3: `docs/RVC_PLAN.md` を更新する**

「4.1 モデル切替の仕様」の冒頭に追加する。

```md
> **実装済み（2026-12-03）**: 画面の「見た目・声」から `.pth` を選べます。詳細は
> `docs/superpowers/specs/2026-12-03-avatar-rvc-model-selection-design.md` を参照してください。
```

- [ ] **Step 4: `AGENTS.md` を更新する**

12 章の末尾（12-22 の後）に追加する。

```md
12-23. **Live2D / RVC のモデル切替は `PUT /api/models/{avatar,rvc}`**
    - Live2D は `AppServer` が `avatar` 設定の変化を検知して `avatar_config` を全クライアントへ配信する。
      `AvatarStage.mount()` は世代番号を持ち、連続切替で古いマウントを破棄する。`?mode=chat` では `none`。
    - RVC は `.pth` だけを選ばせ、`<name>.index` → `<name>_v2.index` → `<name>*.index` の順で自動ペアリングする。
      `models/` 外の `.pth` は 400 で拒否する。切替後の事前ロードは `VoiceConversionService.preload()`（5 秒タイムアウト、失敗は警告）。
    - 既存キーのみ使う（`avatar.enabled/model_path`、`tts.voice_conversion.*`）。新規設定キーは無い。
```

「現在の状態 / TODO」の箇条書きに追加する。

```md
- **Live2D / 声（RVC）のモデル切替（2026-12-03）**: ハンバーガーメニューの「見た目・声」から選択。
  Live2D は `avatar_config` で全タブへ即時配信、RVC は `.pth` を選ぶと index を自動ペアリング。
  設定は `settings.toml` に保存（既存キーのみ）
```

- [ ] **Step 5: `docs/TODO.md` を更新する**

「4. 参考: 現在の実装状況」の表に追加する。

```md
| Live2D / RVC モデル切替（ハンバーガーメニュー） | ✅（`PUT /api/models/avatar\|rvc`） |
```

- [ ] **Step 6: 最終検証を実行する**

Run:

```powershell
npm run verify
```

Expected: `typecheck` → `test`（全件 pass）→ `build` が成功する。

- [ ] **Step 7: コミットしない（ユーザー確認待ち）**

変更内容をユーザーに提示して手動確認を依頼する。コミットはユーザーの明示指示後のみ。

将来のコミット案:

```powershell
git add src tests docs README.md AGENTS.md
git commit -m "feat(ui): Live2D / RVC モデルの切替をハンバーガーメニューに追加"
```

---

## 実行時の注意

- 各タスクは前のタスクの成果物に依存する。順番に実施する
- テストが落ちた場合は、次のタスクへ進まずに原因を直す
- `settings.toml` を直接編集した場合は、アプリを再起動してから `npm run smoke` を実行する（`PATCH /api/config` が古い設定で上書きするため）
- モデル切替の確認中に `settings.toml.bak` が作られるのは正常（既存の保存方式）
