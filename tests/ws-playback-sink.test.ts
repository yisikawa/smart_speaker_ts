import test from "node:test";
import assert from "node:assert/strict";
import type { PlaybackMeta } from "../src/backend/core/ports";
import type { ServerMessage } from "../src/shared/protocol";
import { WsPlaybackSink } from "../src/backend/server/WsPlaybackSink";
import { Logger } from "../src/backend/core/logger";

Logger.configure({ level: "error" });

const meta: PlaybackMeta = {
  utteranceId: "u1",
  text: "こんにちは",
  expression: "exp_01",
  emotion: "happy",
  volumes: [0.5, 1],
  sliceMs: 20,
  durationMs: 100,
};

interface MakeSinkOptions {
  connected?: boolean;
  sent?: ServerMessage[];
  /** 送信のたびに返す送信先 ID（足りなくなったら null = 送れない） */
  targets?: (string | null)[];
  /** demote を渡すか（未指定なら渡さない = 再送なし） */
  withDemote?: boolean;
}

function makeSink(overrides: MakeSinkOptions = {}) {
  const sent = overrides.sent ?? [];
  const targets = [...(overrides.targets ?? ["c1"])];
  const demoted: string[] = [];
  const sink = new WsPlaybackSink({
    send: (message) => {
      const target = targets.length > 0 ? targets.shift()! : null;
      if (target === null) {
        return null;
      }
      sent.push(message);
      return target;
    },
    demote: overrides.withDemote === false ? undefined : (clientId) => {
      demoted.push(clientId);
    },
    hasPrimaryClient: () => overrides.connected ?? true,
    timeoutMarginMs: 1500,
  });
  return { sink, sent, demoted };
}

test("tts_audio を送り、ack で解決する", async () => {
  const sent: ServerMessage[] = [];
  const { sink } = makeSink({ sent });
  const handle = sink.play(Buffer.from([1, 2, 3]), meta);

  assert.equal(sent.length, 1);
  const message = sent[0] as {
    type: "event";
    event: { type: string; utteranceId: string; audio: string; expression?: string; emotion?: string };
  };
  assert.equal(message.type, "event");
  assert.equal(message.event.type, "tts_audio");
  assert.equal(message.event.utteranceId, "u1");
  assert.equal(message.event.audio, "AQID");
  assert.equal(message.event.expression, "exp_01");
  assert.equal(message.event.emotion, "happy");

  sink.resolveDone("u1");
  await handle.finished;
});

test("ack が来なくても時間切れで解決する", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sink } = makeSink();
  const handle = sink.play(Buffer.from([1]), meta);
  t.mock.timers.tick(100 + 1500);
  await handle.finished;
});

test("クライアント不在なら送らず即解決する", async () => {
  const sent: ServerMessage[] = [];
  const { sink } = makeSink({ connected: false, sent });
  assert.equal(sink.isAvailable(), false);
  await sink.play(Buffer.from([1]), meta).finished;
  assert.equal(sent.length, 0);
});

test("stop でも解決する", async () => {
  const { sink, demoted } = makeSink();
  const handle = sink.play(Buffer.from([1]), meta);
  handle.stop();
  await handle.finished;
  assert.deepEqual(demoted, [], "stop は降格しない");
});

test("再生できない通知（ok=false）は降格して別クライアントへ再送する", async () => {
  const { sink, sent, demoted } = makeSink({ targets: ["c1", "c2"] });
  const handle = sink.play(Buffer.from([1]), meta);
  assert.deepEqual(demoted, []);

  sink.resolveDone("u1", false, "c1");
  assert.deepEqual(demoted, ["c1"]);
  assert.equal(sent.length, 2, "再送される");

  // 古いクライアントからの遅い通知では解決しない（再送先の再生を切らない）
  sink.resolveDone("u1", true, "c1");
  let resolved = false;
  void handle.finished.then(() => {
    resolved = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(resolved, false);

  sink.resolveDone("u1", true, "c2");
  await handle.finished;
});

test("時間切れでも降格して再送し、送り先が無くなったら解決する", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sink, sent, demoted } = makeSink({ targets: ["c1", "c2", null] });
  const handle = sink.play(Buffer.from([1]), meta);
  assert.equal(sent.length, 1);

  t.mock.timers.tick(100 + 1500);
  assert.deepEqual(demoted, ["c1"]);
  assert.equal(sent.length, 2, "c2 へ再送される");

  t.mock.timers.tick(100 + 1500);
  assert.deepEqual(demoted, ["c1", "c2"]);
  await handle.finished;
});
