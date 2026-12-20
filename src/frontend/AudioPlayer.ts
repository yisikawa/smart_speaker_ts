import type { ClientCommand, HelloPayload, PipelineEvent } from "../shared/protocol";
import { bytesFromBase64 } from "../shared/audio/pcm";

type AudioEvent = Extract<PipelineEvent, { type: "tts_audio" }>;

/** AudioContext の再開を待つ上限（ms）。自動再生ポリシーでブロックされていると resume が返らないことがある */
const RESUME_TIMEOUT_MS = 300;

export interface AudioPlayerDeps {
  send(command: ClientCommand): void;
  onPlayingChange?(playing: boolean): void;
  /** AudioContext の生成（テスト用。既定は `new AudioContext()`） */
  createContext?: () => AudioContext;
}

/**
 * `tts_audio` を WebAudio で順番に再生する。
 * 再生が終わったら `audio_playback_done` を返し、サーバーの `speaking` を終わらせる。
 *
 * AudioContext が suspended（自動再生ポリシーでユーザー操作待ち）のまま再生を始めると、
 * 鳴らないうえ通知も返らず、あとで操作したときに古い音声が一斉に流れる。
 * そのため running でないときは鳴らさず `audio_playback_done { ok: false }` を返し、
 * サーバーに別クライアントへの再送を任せる。
 */
export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private volume = 1;
  private readonly ready: { event: AudioEvent; buffer: AudioBuffer }[] = [];
  private current: AudioBufferSourceNode | null = null;
  private playing = false;
  /** pump の多重実行防止（AudioContext の resume 待ちの間に decode が続くため） */
  private pumping = false;
  /** 再生中の音量列（口パク用） */
  private currentVolumesInfo: { volumes: number[]; sliceMs: number } | null = null;
  /** 再生開始時の AudioContext 時刻 */
  private startedAt = 0;
  /** stop 後に古い onended が ack を送らないようにするための世代番号 */
  private token = 0;

  constructor(private readonly deps: AudioPlayerDeps) {}

  configure(cfg: HelloPayload["audio"]): void {
    this.volume = Math.min(1, Math.max(0, cfg.outputVolume));
    if (this.gain) {
      this.gain.gain.value = this.volume;
    }
  }

  /**
   * ユーザー操作の中で呼ぶ（自動再生ポリシー対策）。
   * 再開できたら `audio_ready` を送る（再生できず降格されたクライアントの復帰用）。
   */
  async prime(): Promise<void> {
    const ctx = this.context();
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // 次の操作で再試行する
      }
    }
    if (ctx.state === "running") {
      this.deps.send({ type: "audio_ready" });
    }
  }

  enqueue(event: AudioEvent): void {
    void this.decode(event);
  }

  /** 再生中か（口パクの判定に使う） */
  isPlaying(): boolean {
    return this.playing;
  }

  /** 現在の音声の再生位置（ms） */
  elapsedMs(): number {
    return this.ctx ? Math.max(0, (this.ctx.currentTime - this.startedAt) * 1000) : 0;
  }

  /** 再生中の音量列（口パク用）。停止中は null */
  currentVolumes(): { volumes: number[]; sliceMs: number } | null {
    return this.currentVolumesInfo;
  }

  stop(): void {
    this.token += 1;
    this.ready.length = 0;
    this.currentVolumesInfo = null;
    if (this.current) {
      try {
        this.current.stop();
      } catch {
        // 既に停止している場合は無視
      }
      this.current = null;
    }
    if (this.playing) {
      this.playing = false;
      this.deps.onPlayingChange?.(false);
    }
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.gain = null;
  }

  private context(): AudioContext {
    if (!this.ctx) {
      this.ctx = this.deps.createContext?.() ?? new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private async decode(event: AudioEvent): Promise<void> {
    const token = this.token;
    try {
      const copy = new Uint8Array(bytesFromBase64(event.audio));
      const buffer = await this.context().decodeAudioData(copy.buffer as ArrayBuffer);
      if (token !== this.token) {
        // stop() 済み。デコード結果は捨てる（ack も送らない）
        return;
      }
      this.ready.push({ event, buffer });
      void this.pump();
    } catch (error) {
      console.warn("[Audio] 音声をデコードできませんでした", error);
      if (token === this.token) {
        // 再生できなかったことを伝える（サーバーが別クライアントへ再送する）
        this.deps.send({ type: "audio_playback_done", utteranceId: event.utteranceId, ok: false });
      }
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.playing || this.ready.length === 0) {
      return;
    }
    this.pumping = true;
    try {
      while (!this.playing && this.ready.length > 0) {
        const token = this.token;
        const ctx = this.context();
        if (ctx.state !== "running") {
          await this.waitRunning(ctx);
        }
        if (token !== this.token || this.ready.length === 0) {
          return; // stop() 済み
        }
        const next = this.ready.shift()!;
        if (ctx.state !== "running") {
          // 自動再生ポリシーで鳴らせない（ユーザー操作が必要）。
          // 鳴らさずに失敗を通知し、サーバーに別クライアントへの再送を任せる。
          this.deps.send({ type: "audio_playback_done", utteranceId: next.event.utteranceId, ok: false });
          continue;
        }

        const source = ctx.createBufferSource();
        source.buffer = next.buffer;
        if (this.gain) {
          source.connect(this.gain);
        }
        this.playing = true;
        this.current = source;
        this.startedAt = ctx.currentTime;
        this.currentVolumesInfo = { volumes: next.event.volumes, sliceMs: next.event.sliceMs };
        this.deps.onPlayingChange?.(true);

        source.onended = () => {
          if (token !== this.token) {
            return;
          }
          this.current = null;
          this.playing = false;
          this.currentVolumesInfo = null;
          this.deps.send({ type: "audio_playback_done", utteranceId: next.event.utteranceId });
          void this.pump();
        };

        source.start();
      }
    } finally {
      this.pumping = false;
    }
  }

  /** AudioContext が running になるのを待つ（自動再生ポリシーで resume が返らない場合に備えて上限つき） */
  private async waitRunning(ctx: AudioContext): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ctx.resume().catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, RESUME_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
