# VRM アバター統合（Live2D と併存）設計

- 日付: 2026-12-06
- 対象: `smart_speaker_ts`（`develop`）
- 位置づけ: 実装前の設計。As-Is は `docs/DESIGN.md`、To-Be は `docs/REDESIGN.md`。
- 関連: `AGENTS.md` 12-12（アバター描画）、12-13（感情・モーション）、12-23（アバター切替）、
  `docs/superpowers/specs/2026-12-03-avatar-rvc-model-selection-design.md`、
  `docs/superpowers/specs/2026-11-15-vtuber-avatar-design.md` §16（VRM は将来オプションとされていた）

---

## 1. 目的とゴール

VRoid Studio で作成した VRM 1.0 モデル（`sakura.vrm`）を、既存の Live2D アバターと
**同じ「見た目・声」メニューから選べる**ようにする。Live2D は残し、VRM を第 3 のレンダラ
（`vrm`）として追加する。

| # | ゴール | 備考 |
|---|---|---|
| G1 | VRM を選択すると、ページ再読み込みなしで全タブのアバターが切り替わる | 既存の `avatar_config` 配信を再利用 |
| G2 | 発話に合わせて口パクする | 既存の `LipSyncDriver` → `setMouth()` を VRM 表情 `aa` に反映 |
| G3 | 感情タグで表情が変わる | happy / angry / sad / surprised / shy / thinking |
| G4 | 感情に応じた簡単な手続きモーションが動く | うなずき・首振り・首かしげ・仰け反り |
| G5 | まばたき・呼吸・体重移動・髪/服の揺れが常時動く | spring bone 21 本 |
| G6 | 既存の設定キーだけで位置・大きさを調整できる | `avatar.model_path` / `scale` / `offset_x` / `offset_y` |
| G7 | 失敗してもアプリを壊さない | VRM が読めなければ sprite へフォールバック＋トースト |
| G8 | Live2D と相互に切り替えられる | 既存の Live2D 経路は変更しない |

### 1.1 非ゴール（今回やらない）

- VRMA / Mixamo などの外部モーションクリップ再生
- マウスドラッグでの回転・OrbitControls・視線追従
- VRoid Studio 側のカスタム表情作成の自動化
- モデルごとの表情・モーション対応表（設定は全モデル共通のまま）
- `.vroid` プロジェクトファイルの直接読み込み
- VRM 0.x 固有の追加機能（読み込み時の向き補正のみ対応）

### 1.2 受け入れ条件

1. メニューに `sakura（VRM）` が表示され、選択すると全タブが VRM に切り替わる
2. 発話に合わせて口が動き、感情タグで表情と手続きモーションが変わる
3. まばたき・呼吸・髪の揺れが常時動く
4. `scale` / `offset_x` / `offset_y` で大きさ・位置を調整できる
5. Live2D に戻しても既存どおり動く
6. VRM ファイルを壊す/消すと sprite にフォールバックし、トーストが出る
7. `npm run verify`（typecheck → test → build）が緑。新規テストが追加されている
8. `src/backend/config/schema.ts` と `config/settings.default.toml` は変更しない（新規キーなし）
9. `vrm.js` は VRM 選択時のみ遅延ロードされ、`app.js` に three.js を含めない

---

## 2. 現状（As-Is）

| 部品 | 現状 |
|---|---|
| アバター抽象 | `src/frontend/avatar/types.ts` の `AvatarRenderer`。`live2d` / `sprite` / `none` |
| レンダラ選択 | `AvatarStage.mount()` が `config.renderer === "live2d"` のとき `Live2DRenderer`、失敗時は `SpriteRenderer` |
| Live2D ランタイム | `pixi` + `pixi-live2d-display` を `live2d.js`（別バンドル）として遅延ロード |
| モデル一覧 | `listAvatarModels()` が `Live2DModels/` / `live2d-models/` の `*.model3.json` を列挙 |
| モデル配信 | `AppServer` が `Live2DModels/` / `live2d-models/` / `live2d-core/` を `express.static` |
| モデル切替 | `PUT /api/models/avatar` が一覧と完全一致するパスだけ許可。`avatar_config` を全配信 |
| 感情 | `tts_audio.emotion`（意味キー）と `tts_audio.expression`（モデル表情名）を画面へ送る |
| モーション | `[avatar.motions]` の意味キー→グループ名を `selectMotionGroup()` で選び、`playMotion(group)` |
| 設定 | `avatar.*` は `schema.ts` の `DEFAULT_CONFIG` が真実源。新規キーは `settings.default.toml` にも必要 |

### 2.1 対象モデル（確認済み）

`vroid/sakura.vrm`（18,199,564 bytes）を検査した結果:

| 項目 | 値 |
|---|---|
| 形式 | glTF 2.0 / GLB、`VRMC_vrm` specVersion **1.0** |
| メタ | name=`sakura`、authors=`YI` |
| ライセンス | `avatarPermission=onlyAuthor` / `personalNonProfit` / `creditNotation=required` / `modification=prohibited` / `allowRedistribution=false` |
| 表情プリセット | happy / angry / sad / relaxed / surprised / aa / ih / ou / ee / oh / blink / blinkLeft / blinkRight / neutral |
| カスタム表情 | なし（`shy` / `thinking` は未定義） |
| 表情の override | すべて `overrideBlink=none` / `overrideMouth=none` / `overrideLookAt=none` |
| ヒューマノイド | 54 ボーン |
| 揺れもの | `VRMC_springBone` 21 本 |
| その他 | mesh 3 / material 14 / texture 24（PNG） |

ライセンスは「作者のみ・非商用・改変禁止・クレジット必須・再配布不可」。**ローカルで自分が使う分には問題ない**。
VRM ファイルは gitignore し、公開時はクレジット `YI` と再配布不可に注意する。

---

## 3. 設計（To-Be）

### 3.1 基本方針

- `AvatarRenderer` 抽象に **`vrm`** を追加する（`live2d` / `vrm` / `sprite` / `none`）。
- VRM の実行時依存（three.js / three-vrm）は **別バンドル `vrm.js`** にし、VRM 選択時のみ遅延ロードする。
  本体 `app.js` には three.js を含めない。
- 既存の `PUT /api/models/avatar` と `avatar_config` 配信をそのまま使う。新規エンドポイント・新規設定キーは作らない。
- モデルの置き場は `vroid-models/`（`Live2DModels/` と同じ扱い。gitignore）。
- 現在 `vroid/sakura.vrm` にあるファイルを `vroid-models/sakura.vrm` へ移す。`vroid/sakura.vroid`（原本）は残す。

### 3.2 共有型

`src/shared/avatar/modelCatalog.ts`（`AvatarModelInfo` の定義元）:

```ts
export type AvatarModelKind = "live2d" | "vrm";

export interface AvatarModelInfo {
  path: string;          // プロジェクトルート基準（/ 区切り）
  url: string;           // ブラウザから取得する URL
  label: string;         // 表示名（VRM は meta.name、無ければファイル名）
  kind: AvatarModelKind; // 追加
  expressions: string[];
  motions: string[];
}

export function createAvatarModelInfo(options: {
  relativePath: string;
  label: string;
  kind: AvatarModelKind; // 追加
  meta: { expressions: string[]; motions: string[] };
}): AvatarModelInfo;
```

`src/shared/protocol.ts`（再エクスポートとペイロード）:

```ts
export interface AvatarConfigPayload {
  // ...
  renderer: "live2d" | "vrm" | "sprite" | "none"; // vrm を追加
  // 既存フィールドは変更なし
}
```

- `protocol.ts` は `AvatarModelInfo` を `modelCatalog.ts` から再エクスポートしているため、`kind` は自動的に共有される。
- `modelUrl` のコメントを「model3.json または VRM の URL」に更新する。
- `AvatarModelInfo` を返す既存テストの期待値には `kind: "live2d"` が増える。

### 3.3 純粋ロジック（`src/shared/avatar/`）

#### `vrmMetadata.ts`（新規）

GLB の先頭から JSON チャンクだけを取り出して VRM メタ情報を読む。

```ts
export interface VrmMetadata {
  specVersion: string;   // 例 "1.0"
  name: string;          // VRMC_vrm.meta.name（無ければ空文字）
  authors: string[];
  expressions: string[]; // preset + custom のキー
}

/** GLB のバイト列から JSON チャンクを UTF-8 文字列として取り出す（不正なら null） */
export function extractGlbJsonChunk(bytes: Uint8Array): string | null;

/** JSON チャンクから VRM メタ情報を取り出す（VRM 1.0 以外・不正なら null） */
export function parseVrmMetadata(jsonText: string): VrmMetadata | null;
```

- GLB ヘッダー: magic `glTF`、version 2、最初のチャンク type `JSON`。
- `VRMC_vrm` が無い、JSON が壊れている、チャンク長が不正なら `null`。
- VRM 0.x の `VRM` 拡張はメタ取得の対象外（モデル一覧ではファイル名だけ表示し、読み込み時に three-vrm が処理する）。

#### `vrmMapping.ts`（新規）

```ts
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
): string | null;
```

- 設定 `avatar.expressions` に VRM の表情名を書けば、Live2D と同じ仕組みで上書きできる。
- 空の場合は `DEFAULT_VRM_EXPRESSIONS` で感情から選ぶ。

#### `vrmMotion.ts`（新規）

手続きモーションの定義とサンプリング。描画に依存しない純粋関数にする。

```ts
/** 正規化ヒューマノイドボーンへの回転オフセット（ラジアン） */
export interface VrmPoseOffset {
  neck?: { x?: number; y?: number; z?: number };
  head?: { x?: number; y?: number; z?: number };
  spine?: { x?: number; y?: number; z?: number };
  chest?: { x?: number; y?: number; z?: number };
  hips?: { x?: number; y?: number; z?: number };
}

export interface VrmGesture {
  durationMs: number;
  sample(elapsedMs: number): VrmPoseOffset; // 開始/終了は 0 に収束
}

export const VRM_GESTURES: Partial<Record<EmotionKey, VrmGesture>>;

/** 呼吸 + 体重移動（時刻 ms） */
export function sampleVrmIdle(elapsedMs: number): VrmPoseOffset;

/** まばたきの閉じ具合（0..1）。durationMs は 1 回の閉じ→開きの時間（既定 120ms） */
export function sampleVrmBlink(elapsedMs: number, durationMs?: number): number;
```

ジェスチャー案（符号は実装時に実機で確認し、角度は調整してよい）:

| 感情 | 動き | 時間 | 目安 |
|---|---|---|---|
| happy | 小さくうなずく ×2 | 800ms | neck.x 0.10 rad |
| angry | 首を横に振る ×2 | 900ms | neck.y 0.15 rad |
| sad | ゆっくり下を向く | 1400ms | neck.x 0.12 rad |
| surprised | 少し仰け反る | 500ms | neck.x -0.10 rad + chest.x -0.04 rad |
| shy | 首をかしげて下を向く | 1000ms | neck.z 0.12 rad + neck.x 0.06 rad |
| thinking | 首をかしげて上を向く | 1200ms | neck.z 0.10 rad + neck.x -0.06 rad |

- イージングは `easeInOutSine`。開始・終了でオフセット 0 に戻す。
- 呼吸: `chest.x = sin(t * 1.4) * 0.006`、体重移動: `hips.z = sin(t * 0.4) * 0.008` 程度。
- まばたき: 2.5〜6 秒のランダム間隔で約 120ms の閉じ→開き。

#### `vrmFraming.ts`（新規）

```ts
export interface VrmFramingInput {
  modelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  fovDeg: number;       // 例 30
  heightRatio: number;  // 例 0.92
  scale: number;        // avatar.scale
  offsetX: number;      // 0..1（既定 0.5）
  offsetY: number;      // 0..1（既定 0.85）
}

export interface VrmFraming {
  distance: number;     // カメラ z
  modelX: number;       // モデル中心のワールド x
  modelY: number;       // モデル中心のワールド y
  visibleHeight: number;
}

export function computeVrmFraming(input: VrmFramingInput): VrmFraming;
```

計算:

```
visibleHeight = modelHeight / (heightRatio * scale)
distance      = visibleHeight / (2 * tan(fov / 2))
visibleWidth  = visibleHeight * (viewportWidth / viewportHeight)
modelX        = (offsetX - 0.5) * visibleWidth
modelY        = (0.5 - offsetY) * visibleHeight
```

- モデルの bbox 中心を原点へ移動したうえで `(modelX, modelY, 0)` に置く。
- カメラは `(0, 0, distance)` から原点を見る。
- `scale <= 0` や `modelHeight <= 0` は 1 にクランプする。
- `offsetY = 0.85`（既定）で上半身寄り、`0.5` で全身が入る。

#### `motionSelection.ts`（拡張）

```ts
/** VRM 用: 同じ感情の連続再生を抑える。emotion が無い/前回と同じなら null */
export function selectEmotionMotion(
  emotion: EmotionKey | null | undefined,
  current: EmotionKey | null
): EmotionKey | null;
```

### 3.4 バックエンド

#### カタログ（`src/backend/services/avatarCatalog.ts`）

- 既存の `AVATAR_MODEL_DIRS`（`live2d-models` / `Live2DModels`）はそのまま。
- `VRM_MODEL_DIRS = ["vroid-models"] as const` を追加。
- `listAvatarModels(rootDir)` は Live2D と VRM をまとめて返す。
  - Live2D: 既存どおり。`kind: "live2d"` を付ける。
  - VRM: `vroid-models/*.vrm`（直下のみ、拡張子は大文字小文字を無視）を列挙。
    - GLB のヘッダー + JSON チャンクだけを読む（18MB を毎回読まない）。
      実装は `fs.openSync` → 12 バイトのヘッダー → チャンクヘッダー → JSON チャンクだけ `readSync`。
    - `label = meta.name || 拡張子を除いたファイル名`
    - `expressions = meta.expressions`、`motions = []`
    - メタが読めなくても候補には残す（`label = ファイル名`、`expressions = []`）。
  - 並び順は `label` の `localeCompare`、次に `path`。
- `GET /api/avatar/models` も自動的に VRM を含む。

#### 配信（`src/backend/server/AppServer.ts`）

`/vroid-models` を `express.static` で配信する（既存の `/Live2DModels` と同じ設定:
`etag: false`, `lastModified: false`）。

#### ペイロード（`src/backend/server/avatarPayload.ts`）

```ts
const renderer = config.enabled
  ? model
    ? model.kind === "vrm"
      ? "vrm"
      : "live2d"
    : "sprite"
  : "none";
```

- `modelUrl` は `model.url`（VRM は `/vroid-models/sakura.vrm`）。

#### API（`src/backend/server/ApiRouter.ts`）

- `PUT /api/models/avatar` の検証は `listAvatarModels()` の統合一覧をそのまま使う。
- エラーメッセージを「アバターモデルが見つかりません: …（Live2DModels/ または vroid-models/ を確認してください）」に更新。
- 新規エンドポイントなし。

#### 設定

- `avatar.model_path` に `vroid-models/sakura.vrm` を保存する。
- `schema.ts` / `settings.default.toml` は変更しない。

### 3.5 フロントエンド

#### レンダラ抽象（`src/frontend/avatar/types.ts`）

```ts
export type AvatarRendererName = "live2d" | "vrm" | "sprite" | "none";

export interface AvatarRenderer {
  readonly name: AvatarRendererName;
  mount(container: HTMLElement, config: AvatarConfigPayload): Promise<void>;
  setMouth(level: number): void;
  /** name は設定で解決済みの表情名。emotion は VRM の既定対応に使う */
  setExpression(name: string | null, emotion?: EmotionKey | null): void;
  /** group は Live2D 用。emotion は VRM の手続きモーション用 */
  playMotion(group: string | null, emotion?: EmotionKey | null): void;
  destroy(): void;
}
```

- `AvatarRendererName` は `types.ts` へ移し、`AvatarStage.ts` から再エクスポートして既存 import を壊さない。
- 既存の `Live2DRenderer` / `SpriteRenderer` / `NullRenderer` は `group` が `null` のとき no-op にする
  （`playMotion(group: string | null)` へシグネチャ変更。`emotion` は無視）。

#### レンダラ選択（`src/frontend/avatar/AvatarStage.ts`）

- `config.renderer === "vrm"` かつ `config.modelUrl` あり → `VrmRenderer` を試す。
- 失敗したら `console.warn` して `SpriteRenderer` へ。
- Live2D の既存経路は変更しない。
- 世代番号による古いマウント破棄は既存の仕組みをそのまま使う。

#### `VrmRenderer`（新規 `src/frontend/avatar/VrmRenderer.ts`）

- `window.SumikaVrm`（後述）を遅延ロードし、`live2d.js` と同じ 15 秒タイムアウト方式で待つ。
- 読み込み中はコンテナに `.avatar-vrm-loading`（「VRM を読み込み中…」）を出す。
- three.js の型は最小限の自前インターフェースで受け、`app.js` に three を取り込まない
  （`import type` のみ許可）。
- 初期化:
  1. `WebGLRenderer({ alpha: true, antialias: true })`、`setPixelRatio(min(dpr, 2))`
  2. `Scene` + `PerspectiveCamera(30, aspect, 0.1, 100)`
  3. AmbientLight（0.8）+ DirectionalLight（1.0, `(1, 2, 3)`）
  4. `GLTFLoader` + `VRMLoaderPlugin` で VRM を読み込む
  5. VRM 0.x と判定されたら `VRMUtils.rotateVRM0(vrm)` で向きを補正
  6. `VRMUtils.removeUnnecessaryVertices(vrm.scene)` / `VRMUtils.combineSkeletons(vrm.scene)`
     （`removeUnnecessaryJoints` は three-vrm 3.6.1 で非推奨のため使わない）
  7. bbox を計算し、中心を原点へ移動
  8. `computeVrmFraming()` でカメラ距離とモデル位置を決める
  9. `requestAnimationFrame` ループ開始、`canvas.dataset.vrm = "ready"`
- 毎フレーム:
  1. `delta = min(clock.getDelta(), 0.05)`
  2. 正規化ヒューマノイドボーンへ呼吸・体重移動・ジェスチャー・まばたきを適用
     （毎フレーム絶対値を代入する。前フレームの値を加算しない）
  3. `expressionManager.setValue("aa", mouthLevel)`
  4. `vrm.update(delta)`（spring bone はここで更新）
  5. `renderer.render(scene, camera)`
- リサイズ: `ResizeObserver`（無ければ `window.resize`）で canvas サイズ・aspect・フレーミングを更新。
- `setMouth(level)`: 0..1 にクランプして保持。
- `setExpression(name, emotion)`:
  - 現在の感情表情のウェイトを 0 にし、`resolveVrmExpression(name, emotion, available)` の結果を 1 に。
  - `null` なら感情表情をすべて 0 に戻す（neutral に固定しない）。
- `playMotion(group, emotion)`:
  - `emotion` があればそのジェスチャーを開始（再生中なら置き換え）。
  - `group` は無視する（VRM では使わない）。
- `destroy()`:
  - `cancelAnimationFrame`、リスナー解除、ローディング要素除去
  - `VRMUtils.deepDispose(vrm.scene)`、`renderer.dispose()`、canvas 除去
  - 参照を null に

#### 遅延バンドル（新規 `src/frontend/avatar/vrm/vendor.ts`）

```ts
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";

(window as unknown as { SumikaVrm?: unknown }).SumikaVrm = {
  THREE,
  GLTFLoader,
  VRMLoaderPlugin,
  VRMUtils,
};
```

- `scripts/build.js` に 3 本目の esbuild を追加し、`dist/frontend/vrm.js` を IIFE で出力する。
- `scripts/ensure-build.js` の `REQUIRED_OUTPUTS` と `STAMP_OUTPUTS` に `vrm.js` を追加する
  （追加しないと `vrm.js` が古いまま起動する）。

#### アプリ配線（`src/frontend/app.ts` / `StageView.ts`）

- `tts_audio`:
  ```ts
  this.stage.setExpression(event.expression ?? null, event.emotion ?? null);
  const group = selectMotionGroup(this.avatarMotions, event.emotion, this.currentMotion);
  const emotionMotion = selectEmotionMotion(event.emotion ?? null, this.currentEmotionMotion);
  if (group) this.currentMotion = group;
  if (emotionMotion) this.currentEmotionMotion = emotionMotion;
  this.stage.playMotion(group, emotionMotion);
  ```
- `llm_started`: `currentMotion` と `currentEmotionMotion` を両方 `null` に戻す。
- `speaking_finished`: 既存どおり `setExpression(null)`。
- `mountAvatar()` のフォールバック通知:
  - `avatar.renderer === "live2d" && used === "sprite"` → 既存メッセージ
  - `avatar.renderer === "vrm" && used === "sprite"` → 「この VRM モデルは表示できませんでした（立ち絵に切り替えました）」
- `StageView` の `setExpression` / `playMotion` は `AvatarStage` へオプション引数をそのまま渡す。

#### メニュー（`src/frontend/CharacterPanel.ts`）

- 選択肢のラベル: `model.kind === "vrm" ? \`${model.label}（VRM）\` : model.label`
- 注記:
  - VRM では「このモデルは表情・モーションの定義がありません」を出さない（組み込み対応があるため）
  - 一覧が空: 「アバターモデルがありません（Live2DModels/ または vroid-models/ に配置してください）」

#### CSS（`src/frontend/style.css`）

- `.avatar-vrm-canvas`: `.avatar-live2d-canvas` と同じ（`position:absolute; inset:0; width/height:100%; pointer-events:none`）
- `.avatar-vrm-loading`: ステージ中央の控えめなテキスト。読み込み完了で除去。

### 3.6 エラー処理・フォールバック

| 状況 | 挙動 |
|---|---|
| VRM の読み込み・解析失敗 | `AvatarStage` が sprite へフォールバック。トーストで通知。設定は保持 |
| WebGL コンテキスト作成失敗 | 同上 |
| 未対応の VRM バージョン | `VrmRenderer.mount()` が throw → sprite |
| VRM に表情が無い | 設定名 → 組み込みマッピング → no-op の順で解決 |
| 選択後にファイルが消えた | 読み込み失敗 → sprite。設定は保持（次回接続で再試行） |
| 連続切替 | `AvatarStage` の世代番号で古いマウントを破棄（既存） |
| タブ非表示→復帰 | `delta` を 0.05 秒にクランプして跳ねを防ぐ |
| コンテナサイズ 0 | フレーミング計算をスキップし、次回リサイズで再計算 |

### 3.7 ビルド・依存

- `devDependencies` に `three` / `@types/three` / `@pixiv/three-vrm` を追加する
  （`pixi` と同じくバンドル専用のため dev）。
- バージョンは `three@0.187.0` / `@types/three@0.187.0` / `@pixiv/three-vrm@3.6.1` に固定する。
  `three` は型定義を同梱しないため `@types/three` が必要。
- `npm run build` で `dist/frontend/vrm.js` が生成される。
- `vrm.js` は 1〜2MB 程度になる見込み。VRM 選択時のみ読み込む。

### 3.8 モデル配置と gitignore

- `vroid-models/` を正式な置き場にする。
- `vroid/sakura.vrm` を `vroid-models/sakura.vrm` へ移動する（実装時）。
- `.gitignore` に以下を追加:
  ```
  # VRM モデルと VRoid Studio のプロジェクト（ライセンス・サイズのため再配布しない）
  vroid-models/
  vroid/
  ```

---

## 4. テスト計画

### 4.1 純粋ロジック（`node:test`）

| ファイル | 内容 |
|---|---|
| `tests/vrm-metadata.test.ts`（新規） | 正常な GLB JSON チャンク（合成バイト列）からメタ情報を抽出。magic 不正・chunk type 不正・壊れた JSON・`VRMC_vrm` 無しは null。表情 preset + custom の列挙 |
| `tests/vrm-mapping.test.ts`（新規） | 設定名が優先される / 設定名がモデルに無ければ既定対応 / 既定対応も無ければ null / emotion なし |
| `tests/vrm-motion.test.ts`（新規） | 各ジェスチャーの開始・終了が 0、範囲が想定内、duration が正。`selectEmotionMotion` の重複抑制 |
| `tests/vrm-framing.test.ts`（新規） | scale / offsetX / offsetY の変化、scale 0 のクランプ、aspect の反映 |
| `tests/avatar-catalog.test.ts`（拡張） | 一時ディレクトリの `vroid-models/*.vrm` を列挙し `kind="vrm"` / label / expressions を返す。`.vroid` は無視。壊れた VRM も候補に残る。Live2D と混在時の並び順 |
| `tests/avatar-payload.test.ts`（拡張） | VRM 選択時に `renderer="vrm"`、`modelUrl` が `/vroid-models/...`。Live2D は従来どおり |
| `tests/model-catalog.test.ts` | 影響なし（触らない） |

### 4.2 バックエンド API

`tests/api-models-avatar-rvc.test.ts`（拡張）:

- `GET /api/models` の `avatar.models` に VRM が含まれる
- `PUT /api/models/avatar` で VRM を選択すると `settings` が更新される
- 一覧に無い VRM パスは 400
- `enabled=false` でパスが保持される

`tests/app-server.test.ts`（拡張）:

- `avatar.model_path` を VRM に変えると `avatar_config` の `renderer="vrm"` が配られる

### 4.3 フロントエンド

`tests/frontend-script.test.ts`（拡張）:

- `avatar_config` で `renderer: "vrm"` を受けても落ちない
- VRM が sprite に落ちたときのトースト文言
- メニューの `（VRM）` 表記
- `tts_audio` の `emotion` が `playMotion` の第 2 引数へ渡る（fake stage で検証）

### 4.4 手動確認

1. `npm run verify` が緑
2. `.\start.bat` → ハンバーガーメニューで `sakura（VRM）` を選択 → 全タブが切り替わる
3. 発話で口パク、感情タグで表情＋ジェスチャー、まばたき・呼吸・髪の揺れ
4. `scale` / `offset_x` / `offset_y` を変えて構図が変わる（`offset_y=0.5` で全身）
5. Live2D に戻す → 既存どおり動く
6. `vroid-models/sakura.vrm` を一時退避して再選択 → sprite＋トースト
7. アプリ再起動後も VRM が選択されたまま
8. `?mode=chat` では VRM を読み込まない（`none`）

---

## 5. 実装ステップ（TDD）

1. **共有の純粋ロジック**
   - `protocol.ts` の `AvatarModelKind` / `AvatarModelInfo.kind` / `renderer` に `vrm`
   - `vrmMetadata.ts` / `vrmMapping.ts` / `vrmMotion.ts` / `vrmFraming.ts` / `motionSelection.ts`
   - 先にテストを書き、`node:test` で緑にする
2. **バックエンド**
   - `avatarCatalog.ts` の VRM 列挙（GLB ヘッダー読み取り）
   - `avatarPayload.ts` の renderer 選択
   - `AppServer.ts` の `/vroid-models` 配信
   - `ApiRouter.ts` のエラーメッセージ
   - カタログ / ペイロード / API テスト
3. **フロントエンド抽象**
   - `types.ts` / `AvatarStage.ts` の `vrm` と `playMotion(null)` 対応
   - `StageView.ts` / `app.ts` の emotion 受け渡しとフォールバック通知
   - `CharacterPanel.ts` のラベル・注記
   - `frontend-script.test.ts` 更新
4. **VRM レンダラ**
   - `vrm/vendor.ts` と `build.js` の 3 本目バンドル
   - `ensure-build.js` に `vrm.js` を追加
   - `VrmRenderer.ts` と CSS
   - `package.json` に依存追加
5. **仕上げ**
   - `vroid/sakura.vrm` → `vroid-models/sakura.vrm`
   - `.gitignore`
   - README / `docs/REDESIGN.md` / `AGENTS.md` / `docs/TODO.md`
   - `npm run verify` と手動確認

---

## 6. 変更ファイル一覧

| 種別 | ファイル |
|---|---|
| 変更 | `src/shared/protocol.ts` |
| 変更 | `src/shared/avatar/modelCatalog.ts` |
| 新規 | `src/shared/avatar/vrmMetadata.ts` |
| 新規 | `src/shared/avatar/vrmMapping.ts` |
| 新規 | `src/shared/avatar/vrmMotion.ts` |
| 新規 | `src/shared/avatar/vrmFraming.ts` |
| 変更 | `src/shared/avatar/motionSelection.ts` |
| 変更 | `src/backend/services/avatarCatalog.ts` |
| 変更 | `src/backend/server/avatarPayload.ts` |
| 変更 | `src/backend/server/ApiRouter.ts` |
| 変更 | `src/backend/server/AppServer.ts` |
| 変更 | `src/frontend/avatar/types.ts` |
| 変更 | `src/frontend/avatar/AvatarStage.ts` |
| 新規 | `src/frontend/avatar/VrmRenderer.ts` |
| 新規 | `src/frontend/avatar/vrm/vendor.ts` |
| 変更 | `src/frontend/avatar/Live2DRenderer.ts`（`playMotion` の null 許容） |
| 変更 | `src/frontend/avatar/SpriteRenderer.ts` / `NullRenderer.ts`（同上） |
| 変更 | `src/frontend/StageView.ts` |
| 変更 | `src/frontend/app.ts` |
| 変更 | `src/frontend/CharacterPanel.ts` |
| 変更 | `src/frontend/style.css` |
| 変更 | `scripts/build.js` |
| 変更 | `scripts/ensure-build.js` |
| 変更 | `package.json` / `package-lock.json` |
| 変更 | `.gitignore` |
| 新規 | `tests/vrm-metadata.test.ts` |
| 新規 | `tests/vrm-mapping.test.ts` |
| 新規 | `tests/vrm-motion.test.ts` |
| 新規 | `tests/vrm-framing.test.ts` |
| 変更 | `tests/avatar-catalog.test.ts` |
| 変更 | `tests/avatar-payload.test.ts` |
| 変更 | `tests/api-models-avatar-rvc.test.ts` |
| 変更 | `tests/app-server.test.ts` |
| 変更 | `tests/frontend-script.test.ts` |
| 変更 | `README.md` / `docs/REDESIGN.md` / `AGENTS.md` / `docs/TODO.md` |

変更しないもの: `src/backend/config/schema.ts`、`config/settings.default.toml`、
`src/backend/services/modelCatalog.ts`（RVC / STT 用）。

---

## 7. ドキュメント更新

- **README**: VRM の置き場所（`vroid-models/`）、メニューからの選択、`offset_y` による構図調整、
  フォールバック、VRM のライセンスに注意する旨。
- **docs/REDESIGN.md**: アバター描画の節に `vrm` レンダラ、遅延バンドル `vrm.js`、手続きモーション、
  表情の既定対応を追記。
- **AGENTS.md**:
  - 12 章に「VRM は `vrm` レンダラ + `vrm.js` 遅延ロード。`vroid-models/` は gitignore」
  - 「`vrm.js` を `ensure-build.js` の成果物リストに含める」
  - 「VRM の表情は `avatar.expressions` 優先、空なら組み込みマッピング」
  - 「VRM のレイアウトはスプライトと同じ中心アンカー。`offset_y=0.5` で全身」
  - 現在の状態に VRM 対応を追記
- **docs/TODO.md**: 関連項目があれば完了として削除。なければ現状欄に追記。

---

## 8. リスク・除外事項

| リスク | 対応 |
|---|---|
| `vrm.js` が約 1MB 増える | VRM 選択時のみ遅延ロード。`app.js` は不変 |
| three / three-vrm のバージョン不整合 | 実装時に peer 依存を確認して固定。`npm run verify` と実画面で確認 |
| ライセンス（onlyAuthor / 非商用 / 改変禁止 / クレジット必須 / 再配布不可） | ローカル利用は問題なし。公開時はクレジット `YI` を表示し、VRM を再配布しない。gitignore 済み |
| 構図・ジェスチャーの見え方 | 実画面で調整。構図は `scale` / `offset_y` で変更可能。角度は実装時に確認 |
| spring bone と手続きモーションの干渉 | `vrm.update()` の前に正規化ボーンへオフセットを代入する。必要なら頭の回転を neck のみに限定 |
| VRM 0.x の向き | VRM 0.x 判定時に `rotateVRM0()`。対象モデルは 1.0 のため実害なし |
| テストで描画を検証できない | 描画は薄く保ち、計算・対応付けは共有の純粋ロジックとしてテストする。見た目は手動確認 |
| `vroid-models/` の `.vrm` を毎回 18MB 読む | ヘッダー + JSON チャンクだけを `readSync` する。API 呼び出しごとのフル読み込みを避ける |

### 除外事項

- VRMA / Mixamo などの外部モーション
- マウス操作・視線追従・OrbitControls
- モデルごとの表情・モーション対応表
- VRM のカスタム表情作成
- `.vroid` の直接読み込み
