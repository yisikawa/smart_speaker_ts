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
import { makeVrmGlb } from "./helpers/vrm";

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

  const vrmDir = path.join(project.rootDir, "vroid-models");
  fs.mkdirSync(vrmDir, { recursive: true });
  fs.writeFileSync(
    path.join(vrmDir, "sakura.vrm"),
    makeVrmGlb({ name: "sakura", expressions: ["happy"] })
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
      ["vroid-models/sakura.vrm", "Live2DModels/test/test.model3.json"]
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
    assert.ok(
      String(response.body.message).includes("遅くなる"),
      String(response.body.message)
    );
  } finally {
    await api.close();
    project.cleanup();
  }
});

test("PUT /api/models/rvc は .. で始まるファイル名を許可する", async () => {
  const project = createTempProject();
  seedModels(project);
  fs.writeFileSync(
    path.join(project.rootDir, "models", "..foo.pth"),
    Buffer.alloc(8)
  );
  const api = await createApi(project);
  try {
    const response = await putJson(api.base, "/models/rvc", {
      enabled: true,
      modelPath: "models/..foo.pth",
    });
    assert.equal(response.status, 200);
    assert.equal(
      project.config.getTTS().voice_conversion.model_path,
      "models/..foo.pth"
    );
  } finally {
    await api.close();
    project.cleanup();
  }
});

test("index が無いモデルは index_path が空になり warning を返す", async () => {
  const project = createTempProject();
  seedModels(project);
  fs.writeFileSync(path.join(project.rootDir, "models", "noindex.pth"), Buffer.alloc(8));
  const api = await createApi(project);
  try {
    const response = await putJson(api.base, "/models/rvc", {
      enabled: true,
      modelPath: "models/noindex.pth",
    });
    assert.equal(response.status, 200);
    assert.equal(project.config.getTTS().voice_conversion.index_path, "");
    const warnings = response.body.warnings as string[];
    assert.ok(
      warnings.some((warning) => warning.includes("index が見つかりません")),
      warnings.join(" / ")
    );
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
