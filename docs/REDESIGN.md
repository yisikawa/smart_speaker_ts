# Sumika TypeScript — 再設計書（To-Be）

> 現状設計書 [DESIGN.md](./DESIGN.md) の課題分析に基づく再設計。
> 実装は `src/shared` / `src/backend/{config,core,services,conversation,server}` / `src/frontend` に再編済み（v0.3.0）。

---

## 1. 設計方針

現状の最大の問題は「1 つの関数が録音・変換・破棄を抱え込み、設定と実装が乖離している」こと。
再設計では次の 5 点を柱とする。

| # | 方針 | 具体的な対応 |
|---|------|--------------|
| 1 | **レイヤ分離と依存方向の一方向化** | `shared`（型）← `core`（ポート/ユーティリティ）← `services` / `conversation` ← `server` ← `index`（配線） |
| 2 | **ポート＆アダプタ（DI）** | パイプラインは `AudioIO` / `SpeechToText` / `LanguageModel` / `TextToSpeech` の**インターフェースのみ**に依存。実装は `index.ts` で注入 |
| 3 | **純粋ロジックの抽出** | VAD・WAV 変換・設定マージ・TOML 直列化を I/O 非依存の関数/クラスに分離 → 単体テスト可能 |
| 4 | **ストリーム指向 + 中断可能** | `execSync` 廃止、`spawn` + `AbortController`。録音・STT・LLM・再生すべてキャンセル可能 |
| 5 | **設定の単一真実源 + 実行時更新** | `schema.ts` に型と既定値を集約し、検証（範囲補正）と保存（TOML 生成）を提供 |

### 非目標（今回のスコープ外）

- 認証・マルチユーザー・リモート公開（localhost 前提を維持）
- ウェイクワードエンジン（Porcupine 等）の実装 → トリガーは UI / API
- RAG / レシピ DB / 音楽再生 / Home Assistant / プロアクティブ発話 → 設定と拡張点のみ維持

### 音声入力の方式（A 案：ブラウザ録音）

既定は **ブラウザのマイク**（`audio.input_mode = "browser"`）で録音し、発話単位の WAV を
WebSocket（`submit_audio`）で送る。VAD は `src/shared/audio/vad.ts` に置き、
サーバー（ffmpeg モード）とブラウザで**同一実装を共有**する。

- 長所: OS のマイク許可 UI・デバイス選択・入力レベルの可視化が得られ、dshow 名の設定が不要。
  ffmpeg を開かないため、複数プロセスによるデバイス競合も起きない。
- 短所: 録音できるのは画面を開いている間だけ（常駐・ウェイクワードは不可）。
- フォールバック: `audio.input_mode = "server"` で従来の ffmpeg 録音（`AudioService`）に切り替え可能。

---

## 2. アーキテクチャ

```text
                       ┌──────────────────────────────┐
                       │  src/shared/protocol.ts      │  イベント・コマンド・DTO（型のみ）
                       └──────────────┬───────────────┘
                                      │ import type
        ┌─────────────────────────────┼─────────────────────────────┐
        │                             │                             │
┌───────▼────────┐          ┌─────────▼─────────┐         ┌─────────▼────────┐
│  src/frontend  │  WS/HTTP │  src/backend/     │         │  src/backend/    │
│  app.ts        │◄────────►│  server/          │         │  index.ts        │
│  (UI 状態機械) │          │  AppServer        │         │  (Composition    │
└────────────────┘          │  ApiRouter        │         │   Root)          │
                            │  WsHub            │         └────────┬─────────┘
                            └─────────┬─────────┘                  │ 実装を注入
                                      │                            │
                            ┌─────────▼─────────┐                  │
                            │ conversation/     │◄─────────────────┘
                            │ ConversationPipe  │   ports (core/ports.ts)
                            │ ConversationHist  │
                            │ PromptBuilder     │
                            └─────────┬─────────┘
                                      │ インターフェース経由
        ┌──────────────┬──────────────┼───────────────┬──────────────┐
        ▼              ▼              ▼               ▼              ▼
  AudioService  WhisperStt      OllamaLlm      VoicevoxTts    CharacterService
  (ffmpeg/VAD)  (main.exe)      (/api/chat)    (/synthesis)    (TOML)
        │
        ├── services/vad.ts    （純粋ロジック: 発話区間検出）
        └── services/wav.ts    （純粋関数: WAV/PCM/RMS）
```

- **依存方向は常に内向き**。`services` は `server` を知らず、`conversation` は具体実装を知らない。
- 追加の共通部品は `core/` に集約（`logger`, `paths`, `childProcess`, `messages`, `ports`）。

---

## 3. ディレクトリ構成（To-Be）

```text
src/
├── shared/
│   ├── protocol.ts            # PipelineEvent / ClientCommand / ServerMessage / HealthReport
│   └── audio/
│       ├── pcm.ts             # Int16 PCM / WAV / Base64 / リサンプル（ブラウザ・Node 共通）
│       └── vad.ts             # VadEngine（ブラウザの録音とサーバーの録音で共有）
├── backend/
│   ├── index.ts               # コンポジションルート（DI 配線・起動・終了処理）
│   ├── config/
│   │   ├── schema.ts          # 設定型 + DEFAULT_CONFIG（型は非 Partial）
│   │   ├── ConfigManager.ts   # 読込・マージ・検証・保存・パス解決
│   │   ├── merge.ts           # deepMerge / deepClone（純粋関数）
│   │   ├── sanitize.ts        # 範囲検証と補正（純粋関数）
│   │   └── tomlSerializer.ts  # toml v3 に stringify が無いため自前実装
│   ├── core/
│   │   ├── ports.ts           # AudioIO / SpeechToText / LanguageModel / TextToSpeech
│   │   ├── logger.ts          # レベル付きロガー（コンソール + logs/app.log）
│   │   ├── paths.ts           # プロジェクトルート探索
│   │   ├── childProcess.ts    # タイムアウト/中断対応の runProcess
│   │   └── messages.ts        # LLM メッセージ型
│   ├── services/
│   │   ├── AudioService.ts    # ffmpeg 録音（VAD）+ ffplay/SoundPlayer 再生
│   │   ├── vad.ts             # VadEngine（フレーム入力 → 判定）
│   │   ├── wav.ts             # encodeWav / ensureWav / rmsLevel / wavDurationMs
│   │   ├── WhisperSttService.ts
│   │   ├── OllamaLlmService.ts
│   │   ├── VoicevoxTtsService.ts
│   │   └── CharacterService.ts
│   ├── conversation/
│   │   ├── ConversationPipeline.ts  # 状態機械 + ターンループ
│   │   ├── ConversationHistory.ts   # ターン上限付き履歴
│   │   └── PromptBuilder.ts         # system プロンプト生成
│   └── server/
│       ├── AppServer.ts       # Express + HTTP + 静的配信 + ライフサイクル
│       ├── ApiRouter.ts       # REST（health/config/history/tts/devices）
│       ├── audioPayload.ts    # ブラウザ音声（Base64 WAV）の検証
│       └── WsHub.ts           # WebSocket（hello/heartbeat/コマンド振り分け）
└── frontend/
    ├── index.html
    ├── style.css
    ├── mic.ts                 # getUserMedia + AudioWorklet + 共有 VAD（ブラウザ録音）
    └── app.ts                 # UI・WS・ブラウザ録音ループ（esbuild でバンドル）
```

### ビルド成果物

```text
dist/
├── backend/**            # tsc 出力（CommonJS）
├── shared/**             # バックエンドが参照する共有モジュール（CommonJS）
└── frontend/
    ├── app.js            # esbuild でバンドルした IIFE（app.ts + mic.ts + shared/audio）
    ├── app.js.map
    ├── index.html        # scripts/build.js がコピー
    └── style.css         # scripts/build.js がコピー
```

`npm run build` = `clean` → `tsc -p tsconfig.json`（バックエンド） →
`tsc -p tsconfig.frontend.json`（型チェックのみ） → `node scripts/build.js`（HTML/CSS コピー + esbuild バンドル）。

- フロントは **esbuild で 1 ファイルにバンドル（IIFE）**する。tsc の CommonJS 出力は `exports`、
  ES2020 出力は `export {}` や拡張子なし import がブラウザで問題になるため。
- サーバーは `dist/frontend` を優先配信し、未ビルド時は `src/frontend` にフォールバックする（開発時の利便性）。
- `dist/` は gitignore のため `git pull` では更新されない。`start.bat` / `npm start`（`prestart`）は
  `scripts/ensure-build.js` で `src/**` と成果物の mtime を比較し、ソースが新しければ自動で再ビルドする。
  鮮度基準は生成物（`dist/backend/index.js` / `dist/frontend/app.js` / `live2d.js`）の mtime だけを使う
  （コピーされた HTML / CSS は `fs.copyFileSync` が mtime を引き継ぐため、基準にすると毎回ビルドになる）。


---

## 4. 主要インターフェース（`core/ports.ts`）

```ts
export interface AudioIO {
  listInputDevices(): Promise<AudioDevice[]>;
  capture(options: CaptureOptions): CaptureHandle;   // 発話区間を自動で切り出す
  play(wav: Buffer): PlaybackHandle;                 // stop() 可能な再生
  dispose(): Promise<void>;
}

export interface CaptureHandle {
  result: Promise<CaptureResult>;   // { pcm, wav, durationMs, hasSpeech, reason }
  stop(reason?: CaptureEndReason): void;
}

export interface SpeechToText {
  isAvailable(): Promise<boolean>;
  transcribe(wav: Buffer, options?: { signal?: AbortSignal }): Promise<Transcript>;
}

export interface LanguageModel {
  isAvailable(): Promise<boolean>;
  listModels(): Promise<string[]>;
  chatStream(
    messages: LlmMessage[],
    onDelta: (chunk: string) => void,
    options?: ChatOptions          // { signal, temperature, tools }
  ): Promise<string>;
}

export interface TextToSpeech {
  isAvailable(): Promise<boolean>;
  listSpeakers(): Promise<TtsSpeaker[]>;
  synthesize(text: string, options?: TtsOptions): Promise<Buffer>;  // 常にバイナリ
}
```

設計上のポイント:

- **`synthesize` は Buffer を返す**（ファイル I/O を持たない）→ 再生・保存・テストが自由自在。
- **`capture` は「発話 1 つ」を返す**。録音時間の管理は VAD 側の責務で、呼び出し側は待つだけ。
- **`chatStream` は差分コールバック + 最終全文**。呼び出し側は「表示」と「TTS」を分けて扱える。
- すべて `AbortSignal` を受け取り、`ConversationPipeline.stop()` が 1 本で全体を止められる。

---

## 5. 会話パイプラインの状態機械

```text
                    (UI: 聞き取り開始 / テキスト入力 / auto_start)
                                   │
                                   ▼
   ┌──────────┐  発話検出   ┌────────────┐  STT  ┌──────────────┐
   │ recording│───────────►│transcribing│──────►│   thinking   │
   └────┬─────┘            └────────────┘       └──────┬───────┘
        │ 無音タイムアウト / 発話なし                     │ LLM 完了
        ▼                                              ▼
   ┌──────────┐                                  ┌────────────┐
   │   idle   │◄────────── ターン終了 ───────────│  speaking  │
   └──────────┘                                  └─────┬──────┘
        ▲                                              │ バージイン検出
        │                                              ▼
        │                                   既取得の発話を次ターンへ
        │                                    （recording をスキップ）
        └─────────── フォローアップ待機（followup_wait）──┘
```

- 状態は `AssistantState`（`idle` / `waiting_wakeword` / `recording` / `transcribing` /
  `thinking` / `speaking` / `error`）として `{type:"state"}` イベントで通知し、UI と 1:1 対応。
- `busy` フラグで多重起動を防ぎ、実行中の要求にはエラーイベントを返す。
- `stop()` は `active=false` → `AbortController.abort()` → `capture.stop()` → `playback.stop()` を一括実行し、
  ターンループの `finally` で必ず `idle` に戻す。

### 5.1 1 ターンのシーケンス

```text
Pipeline            AudioIO            STT            LLM            TTS          WS/UI
   │ capture(opts) ──► │
   │                   │ ffmpeg dshow → PCM ストリーム → VAD
   │ ◄─ level(10Hz) ───┤                                                  level ──►│
   │ ◄─ speech_start ──┤
   │ ◄─ result(wav) ───┤  （無音 1.0s で自動終了）
   │ state=transcribing, stt_started ────────────────────────────────────────────►│
   │ transcribe(wav) ─────────────────► │
   │ ◄────── transcript ────────────────┤                        stt_complete ───►│
   │ state=thinking, llm_started ─────────────────────────────────────────────────►│
   │ chatStream(msgs, onDelta) ──────────────────────► │
   │ ◄────────────── delta×N ──────────────────────────┤            llm_delta ───►│
   │ ◄────────────── 全文 ─────────────────────────────┤        llm_complete ───►│
   │ synthesize(reply) ──────────────────────────────────────────► │
   │ ◄────────────────────────── wav ──────────────────────────────┤  tts_complete ►│
   │ play(wav) ──► │  （同時にバージイン監視の capture）        speaking_* ────►│
   │ ◄─ finished ──┤
   │ turn_complete / followup_wait ───────────────────────────────────────────────►│
```

### 5.2 フォローアップ（連続会話）

- `conversation.followup_enabled = true` のとき、応答後に `followup_timeout_seconds` だけ
  「発話待ち」の録音を行う（`startTimeoutMs = followup_timeout_seconds × 1000`）。
- 応答直後のエコーを避けるため、待機前に `followup_guard_ms` だけスリープする。
- `max_followup_turns` に達するか、無音タイムアウトで `idle` に戻る。

### 5.3 バージイン（発話による割り込み）

1. TTS 音声の再生を開始（`speaking_started`）
2. 同時に `AudioIO.capture()` をバージイン監視として開始
   - しきい値 = `max(audio.silence_threshold, conversation.barge_in_min_score)`
   - `onSpeechStart` で `playback.stop()` → `{type:"barge_in"}`
3. 再生が自然終了した場合は監視 capture を `stop("aborted")` して破棄
4. バージインが成立した場合は、その capture の結果（WAV）を**次ターンの入力**としてループに戻す

---

## 6. 音声処理の設計（`AudioService` + `VadEngine`）

### 6.1 録音（As-Is の `execSync` を廃止）

```text
ffmpeg -hide_banner -loglevel error \
  -f dshow -audio_buffer_size 50 -i audio=<デバイス名> \
  -ac 1 -ar 16000 -f s16le -
```

- `spawn` + 引数配列で起動するため、デバイス名の空白・日本語・記号をそのまま渡せる（シェル非経由）。
- WAV ファイルを作らず、stdout の PCM を 20ms フレームに分割して VAD に流す（イベントループを止めない）。
- デバイス名が未設定なら `ffmpeg -list_devices` の出力から最初の `(audio)` デバイスを自動選択。
- **録音セッションは直列化**する（`AudioService.deviceLock`）。前の ffmpeg が終了して
  `audio.device_settle_ms` 待ってから次を開くため、バージイン監視とフォローアップが競合しない。
  停止要求と同時に spawn された場合は即 kill し、孤児プロセスを残さない。
- 終了時は必ず `proc.kill()`。`dispose()` で全子プロセスを掃除。
- 録音終了時は `frames` / `peak` をログ出力し、`frames=0` や `peak` が極端に小さい場合は
  UI にエラー（マイクのミュート・入力レベル・他アプリの使用）を通知する。

### 6.2 VAD アルゴリズム（`VadEngine`）

| ステップ | 処理 |
|----------|------|
| フレーム化 | `sample_rate × 2 × frame_ms / 1000` バイト（既定 640B = 20ms） |
| レベル | RMS を 0..1 に正規化し `input_gain` を乗算 |
| 平滑化 | 指数移動平均 `smoothed = α·level + (1-α)·smoothed`（`smoothing_alpha`） |
| キャリブレーション | 開始 `calibration_duration` 秒は暗騒音の最大値を測定（この間は発話判定しない） |
| しきい値 | `max(silence_threshold, noiseFloor × relative_threshold_multiplier)` |
| 発話開始 | しきい値超えが `debounce_frames` 連続 → `speech_start` |
| プリロール | 発話検出時に `pre_roll_ms` 分を遡って取り込む（語頭の欠落防止） |
| 発話終了 | しきい値未満が `silence_duration` 秒継続 → `silence` |
| タイムアウト | 発話開始前の `startTimeoutMs` 超過 → `no_speech` / 全体 `maxDurationMs` → `max_duration` |
| 中断 | `AbortSignal` / `stop()` → `aborted`、デバイス異常 → `device_error` |

純粋ロジックのため、`tests/vad.test.ts` で擬似フレームを流して全分岐を検証している。

### 6.3 再生

- VOICEVOX の出力は WAV なので `ensureWav()` は**ヘッダ付与しない**（As-Is の二重ヘッダを修正）。
- 再生は `ffplay -nodisp -autoexit` を優先し、無ければ PowerShell `Media.SoundPlayer`。
- 音量は `audio.output_volume`（`ffplay -volume`）。`stop()` で即座に停止可能。

### 6.4 STT / LLM / TTS

| サービス | 実装ポイント |
|----------|--------------|
| `WhisperSttService` | `-ng` は **GPU 無効化**フラグ。`use_gpu = false` のときだけ付与。`-fa` / `-nfa` は設定に従う。`-bs`, `-t`, `--prompt` も反映。タイムアウト・中断・一時ディレクトリの後始末あり。**CUDA 版 whisper.cpp は `scripts/setup-whisper-cuda.ps1` で導入**でき、1.9 系では `main.exe` が廃止（`whisper-cli.exe`）のためスクリプトが互換エイリアスを配置する |
| `OllamaLlmService` | NDJSON の**残りバッファ保持**（チャンク境界対策）、非 200 応答の本文をエラーに含める、`AbortSignal` とアプリ独自タイムアウトの二重防御、`think:false` |
| `VoicevoxTtsService` | 応答は常に `Buffer`。`/audio_query` の `speedScale` / `pitchScale` / `volumeScale` を設定値で上書き。ステータス異常は本文付きで throw |

### 6.5 ブラウザ録音（既定モード）

`src/frontend/mic.ts` の `BrowserMic` が担当する。

| 項目 | 実装 |
|------|------|
| マイク取得 | `navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })` |
| 取り込み | `AudioContext` + `AudioWorklet`（Blob URL でプロセッサを登録、追加ファイル不要）。未対応環境は `ScriptProcessor` にフォールバック |
| 自動再生ポリシー | クリック操作中に `AudioContext` を生成して `resume()`。許可ダイアログ待ちで suspend に戻った場合は再度 `resume()` し、それでも駄目なら次のクリックで再開（`pointerdown` を 1 回だけ購読） |
| 診断 | `diagnostics()` が `ctx` / `rate` / `device` / `muted` / `samples` / `secure` を返し、失敗時のトーストに表示 |
| リサンプル | `AudioContext({ sampleRate: 16000 })` を要求。実際のレートが異なる場合は `resample()` で 16kHz に変換 |
| VAD | **サーバーと同一の `VadEngine`**（`src/shared/audio/vad.ts`）。20ms フレームで判定 |
| 送信 | 発話確定時に WAV を生成 → Base64 → `submit_audio`（`format: "wav"`, `sampleRate: 16000`） |
| フォローアップ | 応答後に `followup.timeoutMs` だけ待機して再録音（`turn_complete` 後にクライアントがループ）。`keepListening` が true の間は上限後も「停止」まで継続 |
| マイク確認 | 画面の「マイク確認」で 5 秒だけ録音し、`frames` / `peakLevel` / dBFS を表示（送信しない）。無音・無データ時の切り分けに使う |
| バージイン | 再生中（`speaking_started`）に監視録音を開始し、`onSpeechStart` で `stop_speaking` を送信。取得した発話は次ターンとして送信 |
| 無音・失敗時 | `frames === 0` / `peakLevel` が極小ならトーストで原因（許可・ミュート・入力レベル）を案内 |
| デバイス選択 | 画面の「マイク」セレクト（`enumerateDevices`）。切替時は `stopStream()` → 再オープン |

サーバーは受け取った WAV を `src/backend/server/audioPayload.ts` で検証する
（Base64・サイズ上限 8MB・RIFF/WAVE・16bit モノラル）→ `ConversationPipeline.submitAudio()` で
「STT → LLM → TTS → 再生 → `turn_complete`」を 1 ターン実行する。サーバー側の録音・フォローアップは行わない。

---

## 7. プロトコル仕様

### 7.1 REST API

| メソッド | パス | 内容 |
|----------|------|------|
| GET | `/api/health` | 稼働時間・LLM/TTS/STT の疎通・音声デバイス数・設定警告（`HealthReport`） |
| GET | `/api/state` | `{ state, busy }` |
| GET | `/api/character` | キャラクター定義（name/label/personality/responseRules/catchphrases） |
| GET | `/api/config` | 設定（`home_assistant.token` などはマスク） |
| PATCH | `/api/config` | 設定の部分更新（マージ → 検証 → `settings.toml` 保存） |
| POST | `/api/config/reload` | 設定とキャラクターを再読み込み |
| GET | `/api/models` | 画面のモデル選択用の候補一覧（`ModelCatalog`。Ollama 停止中でも 200 + `llm.available=false`） |
| PUT | `/api/models/llm` | `{model}` で LLM モデルを切替（未導入は 400。即保存し次の発話から有効） |
| PUT | `/api/models/stt` | `{engine, model_path?, sherpa_model_dir?, sherpa_model_type?}` で STT を切替（パス検証あり） |
| GET | `/api/history` | `{ messages: ChatMessage[] }` |
| DELETE / POST | `/api/history`, `/api/history/clear` | 履歴クリア |
| GET | `/api/audio-devices` | 入力デバイス一覧（`ffmpeg -list_devices` 由来） |
| POST | `/api/tts` | `{text}` を読み上げ（会話履歴には残さない） |

モデルの切り替えは `ConfigManager.onChange` に集約する。`SttSwitcher`（`src/backend/services/SttSwitcher.ts`）が
「エンジンと関連設定の署名」の変化だけを見て STT 実装を作り直す（sherpa は recognizer をキャッシュするため、
モデル変更時に再生成が必須）。切替は次の発話から有効で、進行中の `transcribe()` は呼び出し開始時の実装が完遂する。
候補の列挙・検証は `src/backend/services/modelCatalog.ts`（純粋ロジック）に置く。

### 7.2 WebSocket `/ws`

接続直後にサーバーから `hello` を送る（状態・履歴・キャラクター名・バージョン・サービス疎通・現在のモデル）。
30 秒間隔の ping/pong で死活監視し、無応答クライアントは `terminate()`。

```ts
type ClientCommand =
  | { type: "start_listening" }                   // 聞き取り開始（server モードのみ）
  | { type: "stop_listening" }                    // 中断
  | { type: "submit_text"; text: string }          // テキスト入力（STT スキップ）
  | { type: "submit_audio"; format: "wav"; sampleRate: number; data: string } // ブラウザ録音の発話（Base64 WAV）
  | { type: "speak"; text: string }                // 読み上げのみ
  | { type: "stop_speaking" }                      // 再生停止（ブラウザ側のバージイン）
  | { type: "simulate_wakeword"; phrase?: string } // 疑似ウェイクワード
  | { type: "clear_history" }
  | { type: "get_state" }
  | { type: "ping" };

type ServerMessage =
  | HelloPayload
  | { type: "event"; event: PipelineEvent }
  | { type: "state"; state: AssistantState }
  | { type: "history"; messages: ChatMessage[] }
  | { type: "error"; message: string }
  | { type: "pong" };
```

### 7.3 PipelineEvent

| イベント | 用途 |
|----------|------|
| `state` | 状態機械の遷移（UI のステータス表示） |
| `wakeword_detected` | 起動トリガー（句） |
| `recording_started` / `level` / `recording_stopped` | 録音開始・レベルメーター（10Hz）・終了理由 |
| `stt_started` / `stt_complete` | 認識開始・結果（本文・言語・所要時間） |
| `llm_started` / `llm_delta` / `llm_complete` | 生成開始・差分・全文 |
| `tts_started` / `tts_complete` | 音声合成の開始・所要時間 |
| `speaking_started` / `speaking_finished` / `barge_in` | 再生ライフサイクルと割り込み |
| `followup_wait` | 連続会話の待機（残りターン・タイムアウト） |
| `turn_complete` | 1 ターン完了（ターン番号） |
| `history_updated` | 履歴の権威あるスナップショット（UI はこれで再描画） |
| `error` | `scope`（audio/stt/llm/tts/pipeline）付きのエラー |

---

## 8. 設定スキーマの変更点

### 8.1 追加したキー

| テーブル | キー | 既定値 | 意味 |
|----------|------|--------|------|
| `audio` | `frame_ms` | 20 | VAD のフレーム長 |
| `audio` | `pre_roll_ms` | 300 | 発話検出時に遡る長さ |
| `audio` | `output_volume` | 1.0 | 再生音量（0..1） |
| `audio` | `ffmpeg_path` | `""` | ffmpeg の明示パス |
| `audio` | `player` | `"auto"` | `auto` / `ffplay` / `soundplayer` |
| `conversation` | `auto_start` | `false` | 起動直後に録音を始めるか（As-Is は実質 true 固定） |
| `conversation` | `keep_listening` | `true` | フォローアップ上限後も「停止」まで聞き取りを続ける |
| `audio` | `input_mode` | `"browser"` | `browser`（getUserMedia）/ `server`（ffmpeg） |
| `audio` | `device_settle_ms` | 250 | 録音セッション間の待機（server モードのデバイス競合対策） |
| `stt` | `binary_path` | `whisper.cpp/main.exe` | whisper.cpp の実行ファイル |
| `stt` | `threads` | 4 | 推論スレッド数（`-t`） |
| `stt` | `timeout_seconds` | 60 | 認識タイムアウト |
| `stt` | `initial_prompt` | `""` | 認識ヒント（`--prompt`） |
| `llm` | `history_turns` | 6 | プロンプトに含める直近ターン数 |
| `llm` | `model_load_timeout_seconds` | 180 | モデル読み込み待ちの上限（切替直後の初回） |
| `tts` | `timeout_seconds` | 30 | 音声合成タイムアウト |

### 8.2 既定値・意味の変更

| キー | As-Is | To-Be | 理由 |
|------|-------|-------|------|
| `audio.max_record_seconds` | 10 | 12 | 「固定録音時間」から「1 発話の上限」へ意味変更 |
| `audio.silence_threshold` | 0.03 | 0.02 | 相対しきい値（暗騒音×倍率）との併用を前提に調整 |
| `audio.no_speech_timeout` | 3.0 | 3.0 | 参考実装（Sumika v0.3.x）に合わせて維持（ブラウザ録音でも同じ待機時間） |
| `conversation.max_followup_turns` | 2 | 3 | 参考実装（Sumika v0.3.x）に合わせて 3 に戻した |
| `conversation.followup_guard_ms` | 400 | 250 | 参考実装と同じ待機時間 |
| `audio.input_gain` | レベル計算のみ | 実サンプルにも適用 | 小さいマイク入力を実際に増幅できるようにした |
| `conversation.barge_in_min_score` | 0.5 | 0.08 | **RMS（0..1）しきい値**として定義し直した |
| `llm.response_timeout_seconds` | 30 | 60 | 長文応答の打ち切り防止 |
| `llm.model_load_timeout_seconds` | （なし） | 180 | モデル切替直後の読み込みで応答タイムアウトさせない（読み込みを中断すると Ollama 側も中止し、以後ずっと失敗する） |
| `stt.use_gpu` | 意味が逆 | `true` = GPU 使用 | `-ng` の付与条件を修正 |

### 8.3 既存 `settings.toml` からの移行

1. 未指定キーは既定値で補完されるため、**追記なしでも起動可能**。
2. ただし以下は値の見直しを推奨:
   - `conversation.barge_in_min_score = 0.08`（旧 0.5 のままだとバージインしない）
   - `conversation.auto_start`（旧挙動に戻したい場合のみ `true`）
   - `stt.use_gpu`（GPU を使わない環境では `false`）
3. `PATCH /api/config` で更新すると `settings.toml` は
   **コメント無しの正規化された TOML** として再生成される（手書きコメントは失われる）。

### 8.4 HTTPS（LAN 公開・他 PC のマイク）

`[server]` を追加した（`schema.ts` が真実源）。

| キー | 既定 | 意味 |
|---|---|---|
| `https` | `true` | HTTPS で待ち受ける。`certs/server.crt` / `server.key` が無ければ **HTTP にフォールバック**（起動ログに警告） |
| `cert_path` | `""` | 証明書。空なら `<root>/certs/server.crt` |
| `key_path` | `""` | 秘密鍵。空なら `<root>/certs/server.key` |
| `host` | `""` | 待受アドレス。空なら全インターフェース（LAN からアクセス可能） |

- 生成: `npm run https:setup`（`scripts/setup-https.ps1`。mkcert の SAN に LAN IP とコンピュータ名を含める）
- 目的: ブラウザのマイク（`getUserMedia`）は secure context でのみ動くため、
  LAN の IP で開いてもマイクを使えるようにする（`D:\LLMProjects\DictationAny` と同じ方式）
- `WsClient` は `location.protocol` から `ws` / `wss` を選ぶのでフロントの変更は不要
- `certs/` は gitignore（秘密鍵）。他端末は `mkcert -CAROOT` の `rootCA.pem` を信頼ストアへ入れる

---

## 9. As-Is 課題への対応表

| As-Is 課題 | 対応 | 実装箇所 | 検証 |
|------------|------|----------|------|
| 1. VOICEVOX バイナリ破損 | 応答を常に `Buffer` で受ける | `VoicevoxTtsService.request()` | `tests/voicevox-binary.test.ts` |
| 2. WAV 二重ヘッダ | `ensureWav()` で RIFF を判定 | `services/wav.ts` / `AudioService.play()` | `tests/wav.test.ts` |
| 3. `-ng` の意味が逆 | `use_gpu=false` のときだけ付与 | `WhisperSttService.buildArgs()` | コードレビュー（実機依存） |
| 4. `execSync` ブロッキング | `spawn` + ストリーム + VAD | `AudioService.capture()` | スモークテスト（HTTP 応答維持） |
| 5. デバイス名の文字列連結 | `spawn` の引数配列 + 自動検出 | `AudioService.runCapture()` | スモークテスト（日本語デバイス名で成功） |
| 6. 固定 10 秒録音 | VAD による自動区切り | `services/vad.ts` | `tests/vad.test.ts` |
| 7. フォローアップ未実装 | ターンループで継続 | `ConversationPipeline.runLoop()` | `tests/pipeline.test.ts` |
| 8. NDJSON の欠落 | 受信バッファに残りを保持 | `OllamaLlmService.chatStream()` | `tests/ollama-stream.test.ts` |
| 9. ストリーム表示の上書き | 差分を追記して保持 | `frontend/app.ts appendStreamChunk()` | 手動確認 |
| 10. 私有フィールドへの文字列アクセス | DI で `AudioIO` を注入 | `index.ts` → `AppServer` → `ApiRouter` | 型チェック |
| 11. `Partial` のキャスト | `DEFAULT_CONFIG: AppConfig` | `config/schema.ts` | 型チェック |
| 12. 設定 API・CWD 依存 | `getMasked/update/save` + `rootDir` 解決 | `config/ConfigManager.ts` | `tests/config.test.ts` |
| 13. キャンセル不可 | `AbortController` を全経路に | `ConversationPipeline` / services | `tests/pipeline.test.ts` |
| 14. 勝手に録音開始 | `conversation.auto_start`（既定 false） | `ConversationPipeline.start()` | 手動確認 |
| 15. CORS/認証/巨大ボディ | `express.json({limit:"1mb"})`、認証は非目標として明記 | `server/AppServer.ts` | — |
| 16. 子プロセス残留 | `dispose()` + グレースフルシャットダウン | `AudioService.dispose()` / `index.ts` | 手動確認 |
| 17. キャラクター部分抽出 | TOML パーサで全項目読み込み | `services/CharacterService.ts` | `tests/character-prompt.test.ts` |
| 18. ロガー不在 | レベル付きロガー + `logs/app.log` | `core/logger.ts` | スモークテスト |
| 19. 未実装機能の乖離 | 設定ファイルに「未実装」と明記し、ロードマップ化 | 本書 §11 | — |
| 20. テスト不在 | `node:test` による 37 ケース + `typecheck` + `smoke` | `tests/`, `package.json` | `npm test` |

---

## 10. テスト戦略

| 種別 | 対象 | 実行 |
|------|------|------|
| 単体（純粋ロジック） | `wav.ts`（WAV / RMS / 長さ / ゲイン）、`vad.ts`（終了理由・キャリブレーション・中断）、`merge` / `sanitize` / `tomlSerializer`、`ConversationHistory` | `npm test` |
| 結合（ローカル HTTP） | `OllamaLlmService`（NDJSON の分割受信）、`VoicevoxTtsService`（バイナリ透過・パラメータ反映） | `npm test` |
| 結合（DI フェイク） | `ConversationPipeline`（無音 / 1 ターン / テキスト入力 / フォローアップ / バージイン / 中断 / ブラウザ音声 1 ターン / ブラウザモードの録音拒否） | `npm test` |
| ブラウザ実行 | ビルド済み `app.js`（IIFE）を擬似 DOM で実行し、WS 接続・hello 描画・ボタン送信・`file://` 案内を検証 | `npm test` |
| プロトコル | `submit_audio` の Base64/WAV/サイズ/形式の検証 | `npm test` |
| 型 | 全ソース | `npm run typecheck` |
| スモーク（実プロセス） | 起動 → `/api/health` → `/api/config` → `/api/audio-devices` → WS `hello/get_state/ping` | `npm start` した状態で `npm run smoke` |

補足:

- テストは `tsconfig.test.json` で `dist-test/` に出力し、`node --test "dist-test/tests/*.test.js"` で実行する。
- 設定を扱うテストは**一時ディレクトリに `config/` をコピー**して実行し、実設定を書き換えない。
- 実マイク・実 VOICEVOX に依存する部分はフェイクで代替（自動テスト対象外）。

---

## 11. 未実装・拡張ポイント（ロードマップ）

| 項目 | 現状 | 拡張の指針 |
|------|------|------------|
| ウェイクワード | UI / API トリガーのみ（`wakeword.*` は予約） | 常時監視ループを追加し、`WakeWordDetector` 実装から `handleWakeWord()` を呼ぶ |
| STT の常駐化 | 発話ごとに `main.exe` を起動（毎回モデルロード + 初回 JIT） | 同梱の `whisper-server.exe` を常駐させ HTTP で推論する `SpeechToText` 実装を追加（レイテンシ削減） |
| RAG（`[rag]`） | 未実装 | `LanguageModel` の前段に `Retriever` を挟み、`PromptBuilder` にコンテキスト注入 |
| レシピ DB（`[recipe_db]`） | 未実装 | LLM のツール呼び出し（`ChatOptions.tools` は実装済み）で SQLite を検索 |
| 音楽再生（`[music]`） | 未実装 | `AudioIO.play()` を一般化（WAV 以外は ffplay にパスを渡す）。ダッキングは再生音量の動的制御 |
| Home Assistant（`[apps.home_assistant]`） | 未実装 | ツール経由で REST 呼び出し |
| プロアクティブ発話（`[apps.proactive_speech]`） | 未実装 | スケジューラから `ConversationPipeline.speak()` を呼ぶ（`voice` / `ui` フラグで分岐） |
| 認証・公開 | localhost 前提 | リバースプロキシ + トークン認証、CORS のオリジン限定 |
| 音声出力デバイス指定 | 既定デバイスのみ | `ffplay -audio_device` 等で `audio.output_device` を反映 |

---

## 12. 運用手順

### 12.1 セットアップ

```powershell
npm install
npm run build          # 初回のみ。以降は start.bat / npm start が古ければ自動で再ビルド
npm test               # 63 ケース（任意）
```

前提: Ollama（`ollama serve`）と VOICEVOX ENGINE を起動しておく。
`llm.model` は `ollama pull` 済みのモデル名にすること（未取得なら起動時に警告が出る）。

NVIDIA GPU がある場合は CUDA 版 whisper.cpp を導入すると認識が大幅に高速化されます:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-whisper-cuda.ps1   # 差し替え
powershell -ExecutionPolicy Bypass -File scripts\setup-whisper-cuda.ps1 -Restore  # 元に戻す
```

### 12.2 起動と確認

```powershell
.\start.bat              # Windows: 依存/ビルド/外部サービスを確認して起動（ブラウザも開く）
.\start.bat /nobrowser   # ブラウザを開かない
npm start                # 直接起動する場合
```

- ブラウザ: `http://localhost:3000`
- 疎通確認: `npm run smoke`（`/api/health` と `/ws` の hello / ping を検証）
- ログ: コンソール + `logs/app.log`

### 12.3 トラブルシュート

| 症状 | 確認ポイント |
|------|--------------|
| 「マイク入力を開始できませんでした」 | `audio.input_device`（空なら自動検出）、`ffmpeg` の PATH、`/api/audio-devices` の一覧 |
| 入力レベルが 0.000 のまま／途中から認識しない | `npm run check-audio` で実測（`frames` と `peak` dBFS）。Windows のサウンド設定・マイクミュートキー・Realtek ドライバを確認 |
| 発話が検出されない | `audio.silence_threshold` を調整、UI のレベルメーター（`level` イベント）を確認 |
| 認識結果が空 | `stt.model_path` / `stt.binary_path` / `stt.language` |
| LLM が 404 | `llm.model` が未取得（起動時警告）、`ollama list` |
| 音声が出ない | VOICEVOX の起動、`audio.output_volume`、`audio.player`（`ffplay` / `soundplayer`） |
| バージインしない | `conversation.barge_in_enabled`、`barge_in_min_score`（RMS, 既定 0.08） |
| 設定が反映されない | `POST /api/config/reload` または再起動（`PATCH /api/config` は即時保存） |

---

## 付録: As-Is / To-Be ファイル対応

| As-Is | To-Be |
|-------|-------|
| `backend/index.ts` | `backend/index.ts`（コンポジションルートに再設計） |
| `backend/config.ts` | `config/schema.ts` + `config/ConfigManager.ts` + `config/merge.ts` + `config/sanitize.ts` + `config/tomlSerializer.ts` |
| `backend/ollama.ts` | `services/OllamaLlmService.ts`（`core/ports.ts` の `LanguageModel` 実装） |
| `backend/voicevox.ts` | `services/VoicevoxTtsService.ts`（`TextToSpeech` 実装） |
| `backend/whisper.ts` | `services/WhisperSttService.ts`（`SpeechToText` 実装） |
| `backend/audio.ts` | `services/AudioService.ts` + `services/vad.ts` + `services/wav.ts` |
| `backend/pipeline.ts` | `conversation/ConversationPipeline.ts` + `ConversationHistory.ts` + `PromptBuilder.ts` + `services/CharacterService.ts` |
| `backend/server.ts` | `server/AppServer.ts` + `server/ApiRouter.ts` + `server/WsHub.ts` |
| `backend/declarations.d.ts` | 削除（未使用の `node-record-lpcm16` 依存も削除） |
| `src/frontend/*` | 全面刷新（型付きプロトコル、レベルメーター、テキスト入力、履歴同期、再接続バックオフ） |





---

## 13. 音声経路とアバター層（P0 / P0.5 / P1 実装）

VTuber 化の第 1 段。詳細は `docs/superpowers/specs/2026-11-15-vtuber-avatar-design.md`、
手順は `docs/superpowers/plans/2026-11-15-vtuber-p0-p1.md`。

### 13.1 設定（`schema.ts` が真実源）

- `[avatar]`（`enabled` / `model_path` / `scale` / `offset_x,y` / `background` / `lip_sync_*` /
  `emotion_tags_enabled` / `emotion_heuristic_enabled` / `expressions` / `emotion_styles` / `motions`）
- `audio.playback_target = "server" | "browser"`（既定 `browser`。口パクは browser 再生でのみ動く）
- `[llm] keep_alive` / `num_ctx`（VRAM 使用量の制御。Ollama の body へ渡す）
- `[tts] split_sentences` / `prefetch_depth` / `min_sentence_chars` / `max_sentence_chars`（P2 で使用）
- `[gui] layout` / `caption_enabled` / `caption_font_size`（P3 で使用）

### 13.2 読み上げの出力先

```
TurnRunner ── meta（utteranceId / text / volumes / sliceMs / durationMs）──► PlaybackLoop
                                                                         │
                                                            PlaybackRouter（設定 × 接続状況）
                                                              ├─ ServerPlaybackSink（ffplay）
                                                              └─ WsPlaybackSink（tts_audio → ack 待ち）
```

- `volumes` は `shared/audio/envelope.ts` の `buildVolumeEnvelope()`（20ms スライスの RMS を最大値で正規化）。
- `tts_audio` は `WsHub.broadcast()` が横取りして **primary（`?role=display`）にだけ**送る。
- クライアントは再生完了で `audio_playback_done` を返す。来なくても `durationMs + 1500ms` で必ず解決する。
- 表示クライアントが居ない場合は `PlaybackRouter` がサーバー再生へフォールバックする（warn 1 行）。

### 13.3 アバター情報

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
- VRM のモーションは VRMA（`vroid-models/motions/<model>-<name>.vrma`）。`shared/avatar/vrmClips.ts`
  が感情→clip を選び、`playMotion(group, emotion)` の `emotion` を使う。idle は常時ループし、
  メニューの「モーション」から wave / nod / angry / cry / laugh を手動再生できる。
- `tts_audio.emotion` は感情キー（happy / angry / ...）。クライアントは `avatar.motions` で
  モーショングループへ変換して `playMotion()` する。`Motions.Idle` はモデルの待機モーション。
  既定の対応は happy→M05 / angry→M03 / sad→M04 / surprised→M01 / shy→M07 / thinking→M09
  （`schema.ts` と `config/settings.default.toml`）。モーションは `tts_audio` を受けた
  ブラウザ再生（`audio.playback_target = "browser"`）でのみ動き、サーバー再生には無い。
- Live2D / RVC のモデル切替はハンバーガーメニューの「見た目・声」から行う。
  Live2D は `PUT /api/models/avatar` → `AppServer` が `avatar_config` を全クライアントへ配信し、
  `AvatarStage` が世代番号付きで再マウントする。RVC は `PUT /api/models/rvc` →
  `tts.voice_conversion` を保存し、`.pth` から index を自動ペアリングする（`models/` 配下のみ）。

### 13.4 文単位ストリーミング（P2）

```
LLM 差分 ── SentenceSplitter.push() ──► 確定した文 ──► SpeechQueue.enqueue()
                                                          ├─ 先読み 1（次の文を合成）
                                                          ├─ 直列再生（PlaybackSink）
                                                          └─ stop() / AbortSignal で即停止、drain() は必ず解決
```

- `tts.split_sentences = true`（既定）で有効。`false` は従来の「全文 1 回 TTS」。
- `speaking_started` / `speaking_finished` はターン単位で 1 回。文ごとの再生は
  `PlaybackLoop.play(..., { announce: false })` でイベントを抑止する。
- 言語ガードは**文ごと**に検査し、ハングルを検出したら `speech_reset` を出して 1 回だけ生成し直す。
- 文の区切りは `tts.min_sentence_chars` / `tts.max_sentence_chars`、先読みは `tts.prefetch_depth`。



### 13.5 アバター描画とステージ（P3 / P4）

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
- `Live2DRenderer` は pixi 6 + `pixi-live2d-display` 0.4（Cubism 4）を使う。pixi を含むため
  **`dist/frontend/live2d.js` の別バンドル**にし、`?mode=stage` のときだけ遅延ロードする
  （チャット表示では pixi を読み込まない）。Cubism Core は `/live2d-core/live2dcubismcore.min.js`。
- 読み込み失敗（Core 無し・モデル不正・WebGL 不可）は warn を出して sprite へ落ちる。
  成功時は canvas に `data-live2d="ready"` を付け、ヘッドレスの DOM 検査でも判定できる。
- 口パクは `shared/avatar/lipSync.ts` の `mouthLevelAt(volumes, sliceMs, elapsedMs, { previous, smoothing })`。
  `audio_tts` の `volumes` と `AudioPlayer.elapsedMs()` を `LipSyncDriver` が毎フレーム渡す。
  Live2D は `Groups[].Name = "LipSync"` のパラメータ（無ければ `ParamMouthOpenY`）を更新する。
- `StageView` は既定を **studio**（全面キャラクター + 左下チャット + 上部バー + 左ドロワー）にし、
  `?mode=chat`（チャットのみ）/ `?mode=stage&transparent=1`（配信画面）を切り替える。
  字幕は `#stage` の中に置き、stage で表示する
  （`llm_delta` で伸ばし、`llm_complete` で確定。OBS 側のテキストソース不要）。
- チャットのみ（`?mode=chat`）ではアバターを描画しない（pixi を読み込まない）。


### 13.6 感情タグと表情（P5）

- `PromptBuilder` は `avatar.emotion_tags_enabled` のときだけ語彙（`[喜] [怒] [哀] [驚] [照] [考]`）を追加する。
- `shared/avatar/emotion.ts` の `extractEmotion()` が**文ごとに**タグを除去し、`avatar.expressions` で
  モデルの表情名へ解決する（空文字は「変えない」）。未知タグは落とすだけ。
- タグが無ければ `emotion_heuristic_enabled` のときだけ語彙推定（`inferEmotion`）。
- 表情は `PlaybackMeta.expression` → `tts_audio.expression` → `AvatarStage.setExpression()` で反映し、
  `speaking_finished` で解除する。

### 13.7 日英モード切替（P6）

**目的**: 1 つのアプリで「日本語モード / 英語モード」を切り替え、聞き取り・応答・読み上げを揃える。
同一声質での読み上げ（B 案）を先に成立させ、その後に RVC（C 案）を任意で検証する。

**真実源**: `conversation.language`（ja / en）。

- 切替はヘッダのセレクト → `PATCH /api/config { conversation: { language } }` → `ConfigManager.onChange`
- 応答中（`recording` / `transcribing` / `thinking` / `speaking`）は画面が切替を拒否する（`app.ts` の `LANGUAGE_SWITCH_BLOCKED`。
  `error` / `waiting_wakeword` は許可）。状態は `setAssistantState()` に集約し、`view.setState()` を直接呼ばない
- `SttSwitcher.reconfigure()` / `TtsRouter.reconfigure()` が署名の変化を検知して実装を作り直す（次の発話から有効）
- `AppServer` は言語の変化を検知して全クライアントへ `language` 通知（キャラクター名も更新）。
  通知は `character.reload()` の後に配る（`setImmediate` + 例外は `logger.error` で受ける）

**言語パック**（`src/shared/i18n/languagePack.ts`、バックエンドとフロントで共有）

| 領域 | 内容 |
|---|---|
| プロンプト | roleLine / languageRule / languageRuleShort / retryInstruction / speechResetNote |
| STT | whisper の `-l`、SenseVoice の言語 |
| 文分割 | 文末・読点の文字、**略語**（`Mr.` `a.m.` `e.g.`）、min/max |
| 破棄判定 | 短い相槌の allowlist、幻聴パターン |
| 感情 | 推定語彙（`EmotionVocabulary[]`） |
| UI | 切替ラベル・トースト・TTS 失敗文言 |

**STT の切替**: `ConfigManager.getSTT()` が英語モードで `[stt.en]` を上書き合成する。
既定は `engine=whisper, language=en`（sherpa の `nemo_ctc` は日本語専用のため）。whisper の多言語モデルが前提。

**TTS の切替**: `TtsRouter`（`SttSwitcher` と同型）。

- ja: `[tts.ja]`（未指定キーは `[tts]` 直下。既定は GPT-SoVITS）
- en: `[tts.en].engine` により `OpenAiSpeechTtsService`（`/v1/audio/speech`）または `GptSovitsTtsService`（`/tts`）
- **B 案（日英で同じ声）**: `[tts.ja]` と `[tts.en]` に同じエンジン・同じ参照音声を書けば、両モードとも同じ TTS を使う
- **合成後は必ず 16bit PCM モノラルへ正規化**（`services/wavNormalize.ts`）。口パクの `buildVolumeEnvelope()` は
  16bit 以外を解析できず `volumes=[]` になるため
- 言語ガードは「目標言語以外のスクリプト」を検出（ja: ハングル / en: 日本語・中国語・韓国語）

**B 案の候補**（詳細と手順: `docs/TTS_MULTILINGUAL.md`）

| エンジン | 同一声質 | 遅延（実測 RTF） | ライセンス | 判定 |
|---|---|---|---|---|
| **GPT-SoVITS v2（api_v2）** | ◎（参照音声で日英） | **0.45 / 0.49** | MIT | **採用（2026-11 実測）** |
| Qwen3-TTS 0.6B Base | ◎（類似度 0.999） | **3.45 / 3.53** | Apache-2.0 | 速度不足。vLLM-Omni は Windows 非対応 |
| Kokoro-82M（OpenAI 互換） | ✗（クローン不可・ja/en が別話者） | 0.02 級 | Apache-2.0（ja ボイスは未確定） | B 案の単一話者を作れない |
| Chatterbox / IndexTTS / Fish / XTTS | ○ | — | MIT / bilibili / 研究用 / CPML | retired またはライセンス条件で保留 |

**実測（2026-11 / RTX 3060 12GB）**: GPT-SoVITS を ja/en 共通・同じ参照音声にすると **RTF 0.45（ja）/ 0.49（en）・
ja↔en の MFCC 類似度 1.000**（`npm run spike:tts`）。Qwen3-TTS は類似度 0.999 だが RTF 3.45 で不採用。
エンジン単体の計測は `scripts/spike-gpt-sovits.py` / `scripts/spike-qwen-tts.py`。
RTF > 1.0 なら `tts.prefetch_depth` を上げるか別エンジンへ。受け入れ条件は `docs/TTS_MULTILINGUAL.md` の 4 章。

**C 案（RVC）**: `[tts.voice_conversion]`（既定 OFF）。常駐ワーカー（`POST /convert`）にし、
モデルのロードを毎回行わない・固定ファイル名を使わない・出力は 16bit PCM に揃える。
参考実装 `D:\LLMProjects\RVCMultilingual` のパラメータ（rmvpe / index_rate 0.75 / 44.1kHz）を流用する。
VOICEVOX 音源の学習・変換は規約を確認し、自分の声 / 許諾済みの声で検証する。

