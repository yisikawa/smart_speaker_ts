import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { WebSocket } from "ws";
import { AppServer } from "../src/backend/server/AppServer";
import { WsPlaybackSink } from "../src/backend/server/WsPlaybackSink";
import { CharacterService } from "../src/backend/services/CharacterService";
import { Logger } from "../src/backend/core/logger";
import type { ConversationPipeline } from "../src/backend/conversation/ConversationPipeline";
import type { AudioIO, LanguageModel, SpeechToText, TextToSpeech } from "../src/backend/core/ports";
import { createTempProject } from "./helpers/project";
import { makeVrmGlb } from "./helpers/vrm";

/** 空きポートを 1 つ確保する（listen(0) → 取得 → close） */
function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** テストに必要なメソッドだけを持つ pipeline のスタブ */
function createPipelineStub(): ConversationPipeline {
  const pipeline = {
    on: () => () => undefined,
    getState: () => "idle",
    getHistory: () => [],
    clearHistory: () => undefined,
    stop: () => undefined,
    stopSpeaking: () => undefined,
    speak: async () => undefined,
    submitText: async () => undefined,
    submitAudio: async () => undefined,
    handleWakeWord: async () => undefined,
  };
  return pipeline as unknown as ConversationPipeline;
}

/** 条件が満たされるまで待つ（タイムアウトで必ず終わる） */
async function waitFor<T>(probe: () => T | undefined, label: string, timeoutMs = 5000): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`タイムアウト: ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("言語切替の通知は character.reload() 後のキャラクター名を配る", async () => {
  const project = createTempProject({
    copyConfig: true,
    patch: {
      conversation: { language: "ja" },
      llm: {
        character_file: "config/characters/sakura.toml",
        character_file_en: "config/characters/sakura.en.toml",
      },
    },
  });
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

    // 言語と同時に英語キャラクターのファイルも変える（reload の前後で差が出るようにする）
    const enFile = "config/characters/review.en.toml";
    fs.writeFileSync(
      path.join(project.rootDir, "config", "characters", "review.en.toml"),
      'name = "Reviewer"\nlabel = "Strict"\npersonality = "review"\nresponse_rules = "-"\n',
      "utf-8"
    );

    const response = await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversation: { language: "en" },
        llm: { character_file_en: enFile },
      }),
    });
    assert.equal(response.status, 200);

    const notified = await waitFor(
      () => messages.find((message) => message.type === "language"),
      "language 通知の受信"
    );
    assert.equal(notified.language, "en");
    assert.equal(
      (notified.character as { name: string }).name,
      "Reviewer",
      "character.reload() 後の名前が配られる（通知順序の回帰）"
    );
  } finally {
    socket?.close();
    await server.stop();
    project.cleanup();
  }
});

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

test("VRM 設定の変更は renderer=vrm の avatar_config を配信する", async () => {
  const project = createTempProject({
    copyConfig: true,
    patch: {
      avatar: {
        enabled: true,
        model_path: "Live2DModels/hiyori_vts/hiyori.model3.json",
      },
    },
  });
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

test("再生完了通知が来ない display は降格し、control へ送り直す（audio_ready で復帰）", async () => {
  const project = createTempProject({ copyConfig: true });
  const logger = new Logger("TestServer");
  logger.info = () => undefined;
  logger.warn = () => undefined;
  logger.error = () => undefined;

  const character = new CharacterService({ config: project.config, logger });
  const port = await reservePort();
  let server: AppServer;
  const sink = new WsPlaybackSink({
    send: (message) => server.sendToPrimary(message),
    demote: (clientId) => server.demoteAudioClient(clientId),
    hasPrimaryClient: () => server.hasPrimaryClient(),
    logger,
    timeoutMarginMs: 30,
  });
  server = new AppServer({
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
    playbackAck: { resolveDone: (utteranceId, ok, clientId) => sink.resolveDone(utteranceId, ok, clientId) },
  });

  type Message = Record<string, unknown>;
  const controlMessages: Message[] = [];
  const displayMessages: Message[] = [];
  let control: WebSocket | null = null;
  let display: WebSocket | null = null;
  const isAudio = (message: Message, utteranceId: string): boolean => {
    const event = message.event as { type?: string; utteranceId?: string } | undefined;
    return message.type === "event" && event?.type === "tts_audio" && event.utteranceId === utteranceId;
  };
  const meta = (utteranceId: string) => ({
    utteranceId,
    text: "こんにちは",
    volumes: [],
    sliceMs: 20,
    durationMs: 10,
  });

  try {
    await server.start();
    control = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    control.on("error", () => undefined);
    control.on("message", (data) => controlMessages.push(JSON.parse(String(data)) as Message));
    await waitFor(() => controlMessages.find((message) => message.type === "hello"), "control の hello");

    display = new WebSocket(`ws://127.0.0.1:${port}/ws?role=display`);
    display.on("error", () => undefined);
    display.on("message", (data) => displayMessages.push(JSON.parse(String(data)) as Message));
    await waitFor(() => displayMessages.find((message) => message.type === "hello"), "display の hello");

    // 1 文目: display に送られるが ack が来ない → タイムアウトで降格し control へ再送
    const first = sink.play(Buffer.from([1, 2, 3]), meta("u1"));
    await waitFor(() => displayMessages.find((m) => isAudio(m, "u1")), "display への u1");
    assert.equal(controlMessages.some((m) => isAudio(m, "u1")), false, "ack 待ちの間は再送しない");

    await waitFor(() => controlMessages.find((m) => isAudio(m, "u1")), "control への u1 再送");
    control.send(JSON.stringify({ type: "audio_playback_done", utteranceId: "u1" }));
    await first.finished;

    // 2 文目: 降格済みなので最初から control に送られる
    const second = sink.play(Buffer.from([1]), meta("u2"));
    await waitFor(() => controlMessages.find((m) => isAudio(m, "u2")), "control への u2");
    control.send(JSON.stringify({ type: "audio_playback_done", utteranceId: "u2" }));
    await second.finished;
    assert.equal(displayMessages.some((m) => isAudio(m, "u2")), false, "降格中は display に送らない");

    // display が audio_ready を送ると音声出力担当に復帰する（ping で処理順を保証）
    display.send(JSON.stringify({ type: "audio_ready" }));
    display.send(JSON.stringify({ type: "ping" }));
    await waitFor(() => displayMessages.find((message) => message.type === "pong"), "pong");

    const third = sink.play(Buffer.from([1]), meta("u3"));
    await waitFor(() => displayMessages.find((m) => isAudio(m, "u3")), "display への u3");
    display.send(JSON.stringify({ type: "audio_playback_done", utteranceId: "u3" }));
    await third.finished;
  } finally {
    control?.close();
    display?.close();
    await server.stop();
    project.cleanup();
  }
});
