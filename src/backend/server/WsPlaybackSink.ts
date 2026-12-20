import { bytesToBase64 } from "../../shared/audio/pcm";
import type { ServerMessage } from "../../shared/protocol";
import { Logger } from "../core/logger";
import type { PlaybackHandle, PlaybackMeta, PlaybackSink } from "../core/ports";

export interface WsPlaybackSinkDeps {
  /** 音声を primary へ送る。戻り値は送信先のクライアント ID（送れなければ null） */
  send: (message: ServerMessage) => string | null;
  /** 再生できなかったクライアントを音声出力担当から外す（別クライアントへ切り替わる） */
  demote?: (clientId: string) => void;
  /** 音声を鳴らせるクライアントがいるか */
  hasPrimaryClient: () => boolean;
  logger?: Logger;
  /** ack が来ないときの猶予（ms） */
  timeoutMarginMs?: number;
}

interface Pending {
  /** クライアントの `audio_playback_done` を受ける（ok=false は再生できなかった通知） */
  onResult(ok: boolean, fromId?: string): void;
}

/**
 * ブラウザ（WebAudio）で再生する sink。
 * `tts_audio` を送り、クライアントの `audio_playback_done` を待つ。
 *
 * - 通知が来なくても **必ず** `durationMs + 猶予` で解決する（`speaking` で固まらないため）
 * - 通知が来ない / `ok: false`（自動再生ポリシーで鳴らせない等）のクライアントは
 *   音声出力担当から外し（`demote`）、同じ音声を別クライアントへ送り直す
 *   （スマホ等の表示担当がスリープ・自動再生ブロックで無音のまま音声を捨てるのを防ぐ）
 */
export class WsPlaybackSink implements PlaybackSink {
  readonly kind = "browser" as const;
  private readonly logger: Logger;
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly deps: WsPlaybackSinkDeps) {
    this.logger = deps.logger ?? new Logger("Playback");
  }

  isAvailable(): boolean {
    return this.deps.hasPrimaryClient();
  }

  play(wav: Buffer, meta: PlaybackMeta): PlaybackHandle {
    if (!this.isAvailable()) {
      return { finished: Promise.resolve(), stop: () => undefined };
    }

    let resolveFinished!: () => void;
    const finished = new Promise<void>((resolve) => {
      resolveFinished = resolve;
    });
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** いま通知を待っているクライアント ID */
    let targetId: string | null = null;

    const clearTimer = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimer();
      this.pending.delete(meta.utteranceId);
      resolveFinished();
    };

    const message: ServerMessage = {
      type: "event",
      event: {
        type: "tts_audio",
        utteranceId: meta.utteranceId,
        text: meta.text,
        expression: meta.expression,
        emotion: meta.emotion,
        audio: bytesToBase64(wav),
        volumes: meta.volumes,
        sliceMs: meta.sliceMs,
        durationMs: meta.durationMs,
      },
    };

    const armTimer = (): void => {
      clearTimer();
      timer = setTimeout(() => {
        this.logger.warn(`再生完了通知が来ません: ${meta.utteranceId}（タイムアウトで継続します）`);
        retryOrFinish();
      }, Math.max(0, meta.durationMs) + (this.deps.timeoutMarginMs ?? 1500));
      (timer as unknown as { unref?: () => void }).unref?.();
    };

    /** 送る。送れたらそのクライアントの通知を待つ（タイマーを張り直す） */
    const send = (): boolean => {
      const sentTo = this.deps.send(message);
      if (!sentTo) {
        return false;
      }
      targetId = sentTo;
      armTimer();
      return true;
    };

    /** 再生を確認できなかった: そのクライアントを外して別クライアントへ送り直す */
    const retryOrFinish = (): void => {
      if (settled) {
        return;
      }
      clearTimer();
      const failedId = targetId;
      targetId = null;
      if (failedId && this.deps.demote) {
        this.deps.demote(failedId);
        if (send()) {
          this.logger.info(
            `音声を別のクライアントへ再送します: ${meta.utteranceId}（${failedId} → ${targetId}）`
          );
          return;
        }
      }
      finish();
    };

    const pending: Pending = {
      onResult: (ok, fromId) => {
        if (settled) {
          return;
        }
        if (fromId !== undefined && targetId !== null && fromId !== targetId) {
          // 降格済みの旧クライアントから遅れて届いた通知は無視する（送り直し先の再生を切らない）
          return;
        }
        if (ok) {
          finish();
          return;
        }
        retryOrFinish();
      },
    };

    this.pending.set(meta.utteranceId, pending);
    if (!send()) {
      this.logger.warn("音声を送信できませんでした（クライアント未接続）");
      finish();
    }

    return { finished, stop: finish };
  }

  /** クライアントの `audio_playback_done` を受ける（ok=false は再生できなかった通知） */
  resolveDone(utteranceId: string, ok = true, clientId?: string): void {
    this.pending.get(utteranceId)?.onResult(ok, clientId);
  }

  /** 待機中の再生をすべて解く（終了処理用） */
  dispose(): void {
    for (const pending of [...this.pending.values()]) {
      pending.onResult(true);
    }
  }
}
