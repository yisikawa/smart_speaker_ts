/**
 * フロントエンド / バックエンド共有プロトコル定義。
 *
 * このファイルは「型のみ」を公開する。フロントエンドは `import type` でのみ参照するため、
 * コンパイル後の JavaScript には実行時依存（require）が残らない。
 */

import type { EmotionKey } from "./avatar/emotion";
import type { AvatarModelInfo } from "./avatar/modelCatalog";
import type { LanguageMode } from "./i18n/languagePack";

export type { AvatarModelInfo } from "./avatar/modelCatalog";
export type { LanguageMode } from "./i18n/languagePack";

/** アシスタントの全体状態（UI のステータス表示と 1:1 で対応する） */
export type AssistantState =
  | "idle"
  | "waiting_wakeword"
  | "recording"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "error";

/** 1 ターン分の会話メッセージ */
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** epoch ミリ秒 */
  at: number;
}

/** 録音終了理由 */
export type CaptureEndReason =
  | "silence"
  | "no_speech"
  | "max_duration"
  | "aborted"
  | "device_error";

/** パイプライン → クライアントへ流れるイベント */
export type PipelineEvent =
  | { type: "state"; state: AssistantState }
  | { type: "wakeword_detected"; phrase: string }
  | { type: "recording_started" }
  | { type: "level"; level: number; threshold: number }
  | { type: "recording_stopped"; durationMs: number; reason: CaptureEndReason }
  | { type: "stt_started" }
  | { type: "stt_complete"; text: string; language: string; elapsedMs: number }
  | { type: "llm_started" }
  | { type: "llm_delta"; content: string }
  | { type: "llm_complete"; text: string; elapsedMs: number }
  | { type: "tts_started" }
  | { type: "tts_complete"; elapsedMs: number }
  | { type: "speaking_started" }
  | { type: "speaking_finished" }
  | { type: "barge_in" }
  | { type: "followup_wait"; turn: number; maxTurns: number; timeoutMs: number }
  | { type: "turn_complete"; turn: number }
  /** 認識結果を破棄した（幻聴・エコー・短すぎる断片など）。ターンは成立していない */
  | { type: "turn_skipped"; reason: string }
  | { type: "history_updated"; messages: ChatMessage[] }
  /** 1 文ぶんの音声（ブラウザ再生用）。`speaking_started` の後、`speaking_finished` の前に来る */
  | {
      type: "tts_audio";
      utteranceId: string;
      /** 表示用テキスト（感情タグは除去済み） */
      text: string;
      /** 発火する表情（モデルの表情名） */
      expression?: string;
      /** 感情キー（クライアントのモーション選択用） */
      emotion?: EmotionKey;
      /** base64 WAV */
      audio: string;
      /** 20ms スライスごとの 0..1（口パク用） */
      volumes: number[];
      sliceMs: number;
      durationMs: number;
    }
  /** 言語ガードで読み直す（画面は「日本語で生成し直しています」を出す） */
  | { type: "speech_reset" }
  | { type: "error"; scope: string; message: string };

/** クライアント → サーバーへ送るコマンド */
export type ClientCommand =
  | { type: "start_listening" }
  | { type: "stop_listening" }
  | { type: "submit_text"; text: string }
  | { type: "submit_audio"; format: "wav"; sampleRate: number; data: string }
  | { type: "speak"; text: string }
  | { type: "stop_speaking" }
  | { type: "simulate_wakeword"; phrase?: string }
  | { type: "clear_history" }
  | { type: "get_state" }
  /**
   * ブラウザでの再生完了通知（サーバーが speaking を終えるために必要）。
   * `ok: false` は再生できなかった通知（自動再生ポリシーで鳴らせない・デコード失敗など）で、
   * サーバーは別クライアントへ送り直す。省略時は true。
   */
  | { type: "audio_playback_done"; utteranceId: string; ok?: boolean }
  /** ブラウザ再生を開始できる状態になった通知（自動再生ポリシー解除時。音声出力担当の降格を解除する） */
  | { type: "audio_ready" }
  | { type: "ping" };

/** アバター描画に必要な設定（hello / avatar_config で配る） */
export interface AvatarConfigPayload {
  enabled: boolean;
  renderer: "live2d" | "vrm" | "sprite" | "none";
  /** ブラウザから取得する model3.json または VRM の URL（無ければ空文字） */
  modelUrl: string;
  /** 立ち絵画像の URL（無ければ空文字。空なら CSS 立ち絵） */
  spriteUrl: string;
  scale: number;
  offsetX: number;
  offsetY: number;
  background: string;
  /** 意味キー → モデルの表情名 */
  expressions: Record<string, string>;
  /** 意味キー → モデルのモーショングループ名 */
  motions: Record<string, string>;
  /** 意味キー → VOICEVOX のスタイル名 */
  emotionStyles: Record<string, string>;
  idleMotionIntervalSeconds: number;
  lipSync: { sliceMs: number; smoothing: number; gain: number };
  /** プロンプトと同じ感情キー（UI 表示用） */
  emotionTags: string[];
}

/** 依存サービス（LLM / TTS / STT）の疎通状態 */
export interface ServiceStatus {
  llm: boolean;
  tts: boolean;
  stt: boolean;
}

/** 音声入力の方式（browser: ブラウザのマイク / server: サーバーの ffmpeg） */
export type InputMode = "browser" | "server";

/** STT エンジン名（`src/backend/config/schema.ts` の SttEngine はこの別名） */
export type SttEngineName = "whisper" | "sherpa";

/** sherpa-onnx のモデル種別（使用する ONNX 一式の構成を決める） */
export type SherpaModelTypeName =
  | "nemo_transducer"
  | "nemo_ctc"
  | "sense_voice"
  | "zipformer_transducer";

/** whisper.cpp のモデル候補（models/*.bin） */
export interface WhisperModelOption {
  /** 設定へ保存するパス（プロジェクトルート基準） */
  path: string;
  /** 表示名（ファイル名） */
  label: string;
  sizeBytes: number;
}

/** RVC モデル候補（models/*.pth） */
export interface RvcModelOption {
  /** 設定へ保存するパス（プロジェクトルート基準・`/` 区切り） */
  path: string;
  /** 自動ペアリングで見つかった index（無ければ空文字） */
  indexPath: string;
  label: string;
  sizeBytes: number;
}

/** sherpa-onnx のモデル候補（tokens.txt を含むディレクトリ） */
export interface SherpaModelOption {
  /** 設定へ保存するディレクトリ（プロジェクトルート基準） */
  dir: string;
  /** 表示名（ディレクトリ名） */
  label: string;
  /** ファイル構成から推定したモデル種別 */
  suggestedModelType: SherpaModelTypeName;
}

/** GET /api/models のレスポンス（画面のモデル選択に使う） */
export interface ModelCatalog {
  stt: {
    engine: SttEngineName;
    current: {
      modelPath: string;
      sherpaModelDir: string;
      sherpaModelType: SherpaModelTypeName;
    };
    whisper: WhisperModelOption[];
    sherpa: SherpaModelOption[];
  };
  llm: {
    /** 現在使用中のモデル（config の値） */
    model: string;
    /** Ollama に導入済みのモデル（取得できなければ空配列） */
    models: string[];
    /** Ollama に接続できたか */
    available: boolean;
  };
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
}

/** 現在選択中のモデル（hello で表示に使う） */
export interface ModelSelection {
  stt: { engine: SttEngineName; label: string };
  llm: { model: string };
  /** 読み上げ（言語モードで決まる実効値） */
  tts?: { engine: string; label: string };
}

/** 言語切り替えの通知（config 更新時に全クライアントへ配る） */
export interface LanguagePayload {
  type: "language";
  language: LanguageMode;
  character: { name: string; label: string };
}

/** PUT /api/models/stt・PUT /api/models/llm のレスポンス */
export interface ModelUpdateResult {
  ok: boolean;
  warnings: string[];
  services: ServiceStatus;
  /** 画面に出す結果メッセージ */
  message: string;
}

/** 接続直後に送られる初期化メッセージ */
export interface HelloPayload {
  type: "hello";
  state: AssistantState;
  history: ChatMessage[];
  character: { name: string; label: string };
  /** 現在の応答言語（ja / en） */
  language: LanguageMode;
  user: string;
  version: string;
  services: ServiceStatus;
  /** 現在選択中のモデル（旧サーバーとの互換のため任意） */
  models?: ModelSelection;
  /** アバターの表示情報 */
  avatar: AvatarConfigPayload;
  /** ブラウザ側の録音制御に必要な情報 */
  audio: {
    inputMode: InputMode;
    /** 再生の出力先（サーバーが選んだ実効値） */
    playbackTarget: "server" | "browser";
    /** このタブが音声を鳴らす担当か */
    isPrimary: boolean;
    /** ブラウザ再生の音量（0..1） */
    outputVolume: number;
    sampleRate: number;
    noSpeechTimeoutMs: number;
    followup: {
      enabled: boolean;
      maxTurns: number;
      timeoutMs: number;
      guardMs: number;
      /** 上限に達しても聞き取りを続けるか */
      keepListening: boolean;
    };
    bargeIn: { enabled: boolean; minScore: number };
    silenceThreshold: number;
    maxRecordMs: number;
    /** ブラウザの VAD に使う設定（サーバー側と同じアルゴリズム） */
    vad: {
      frameMs: number;
      preRollMs: number;
      silenceDurationMs: number;
      smoothingAlpha: number;
      relativeThresholdMultiplier: number;
      /** 相対しきい値の上限（環境音でしきい値が跳ね上がらないようにする） */
      maxSilenceThreshold: number;
      calibrationMs: number;
      debounceFrames: number;
      inputGain: number;
    };
  };
}

/** サーバー → クライアントへ流れるメッセージ */
export type ServerMessage =
  | HelloPayload
  | { type: "event"; event: PipelineEvent }
  | { type: "state"; state: AssistantState }
  | { type: "history"; messages: ChatMessage[] }
  | LanguagePayload
  | { type: "avatar_config"; avatar: AvatarConfigPayload }
  | { type: "error"; message: string }
  | { type: "pong" };


/** 認識結果の破棄理由ごとの回数（SpeechGate が数える） */
export interface SkipStats {
  hallucination: number;
  short: number;
  echo: number;
  repeat: number;
}

/** 直近の録音結果（サーバー録音モードのときのみ） */
export interface CaptureStats {
  count: number;
  lastFrames: number;
  lastPeakLevel: number;
  lastReason: CaptureEndReason;
  lastAt: number;
}

/** GET /api/diagnostics のレスポンス（障害切り分け用のスナップショット） */
export interface DiagnosticsReport {
  state: AssistantState;
  busy: boolean;
  /** 破棄の内訳（幻聴・短断片・エコー・繰り返し） */
  skips: SkipStats;
  /** 直近に破棄した認識結果 */
  lastSkip: { reason: string; text: string; at: number } | null;
  /** サーバー録音モードの直近の録音結果（ブラウザモードでは null） */
  capture: CaptureStats | null;
  services: ServiceStatus;
  warnings: string[];
  /** 音声まわりの主要設定（現在値） */
  audio: {
    input_mode: string;
    silence_threshold: number;
    silence_threshold_max: number;
    silence_duration: number;
    max_record_seconds: number;
    barge_in_enabled: boolean;
  };
}

/** GET /api/health のレスポンス */
export interface HealthReport {
  ok: boolean;
  version: string;
  uptimeSec: number;
  services: ServiceStatus;
  audioDevices: number;
  warnings: string[];
}

/** GET /api/avatar/models のレスポンス */
export interface AvatarModelCatalog {
  models: AvatarModelInfo[];
}

