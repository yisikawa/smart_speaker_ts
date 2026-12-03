# Live2D / RVC モデル選択（ハンバーガーメニュー）設計

- 日付: 2026-12-03
- 対象: `smart_speaker_ts`（`develop`）
- 位置づけ: 実装前の設計。As-Is は `docs/DESIGN.md`、To-Be は `docs/REDESIGN.md`。
- 関連: `docs/RVC_PLAN.md`（RVC の実測・API 案）、`AGENTS.md` 12-17（RVC）、12-12（アバター）

---

## 1. 目的とゴール

ハンバーガーメニューから **Live2D モデル**と **RVC（声質変換）モデル**を選べるようにする。

| # | ゴール | 備考 |
|---|---|---|
| G1 | ドロワー直下に「見た目・声」セクションを追加する | 開いた瞬間に 2 つのセレクトが見える |
| G2 | Live2D モデルを選ぶと、再接続なしで全クライアントの表示が切り替わる | `avatar_config` を WebSocket で配信 |
| G3 | RVC モデルを選ぶと、次の発話から声が変わる | `.pth` だけ選ばせ、index は自動ペアリング |
| G4 | 選択は `settings.toml` に永続化され、次回起動でも維持される | 既存キーのみ。新規キーは増やさない |
| G5 | 失敗してもアプリを壊さない | Live2D は sprite へ、RVC は素の声へフォールバック |

### 1.1 非ゴール（今回やらない）

- `settings.toml` のコメント保持（保存方式は既存の全体正規化＝案 A。コメントは `.bak` に退避）
- サムネイル付きモデル選択モーダル
- モデルごとの表情・モーション対応表（`avatar.expressions` / `avatar.motions` は共通のまま）
- RVC の試聴（サンプル再生）ボタン
- 言語別の RVC モデル（RVC は ja/en 共通）
- `models/` の再帰走査（v1 は `models/*.pth` の直下のみ）

### 1.2 受け入れ条件

1. ハンバーガーメニューを開くと「見た目・声」があり、現在の Live2D / RVC が選択されている。
2. Live2D を切り替えると、開いている全タブが**ページ再読み込みなしで**切り替わる。壊れたモデル（moc3 v6 等）は sprite にフォールバックし、トーストで知らせる。
3. RVC を切り替えると `settings.toml` の `tts.voice_conversion.{enabled, model_path, index_path}` が更新され、次の発話から新しい声になる。index は `.pth` から自動で決まる。
4. 「（表示しない）」「（声質変換なし）」で無効化できる。無効化してもモデルパスは保持される。
5. 存在しないパス・`models/` 外の `.pth`・一覧に無い Live2D モデルは 400 で拒否され、設定は変わらない。
6. `npm run verify`（typecheck → test → build）が緑。新規テストが追加されている。
7. README / `docs/REDESIGN.md` / `docs/RVC_PLAN.md` / `AGENTS.md` が更新されている。
8. `src/backend/config/schema.ts` と `config/settings.default.toml` は**変更しない**（新規キーなし）。

---

## 2. 現状（As-Is）

| 部品 | 現状 |
|---|---|
| Live2D 一覧 | `GET /api/avatar/models` が `listAvatarModels()` の結果を返す（UI 未接続） |
| Live2D 設定 | `avatar.enabled` / `avatar.model_path` はあるが、変更は再接続時の `hello.avatar` まで反映されない |
| RVC 設定 | `tts.voice_conversion.{enabled, model_path, index_path}` はあるが、画面からは変更できない |
| RVC 一覧・ペアリング | 未実装（`docs/RVC_PLAN.md` に設計案あり） |
| RVC ワーカー | `POST /model` で事前ロードできる（ウォームアップは同期実行しない） |
| 既存のモデル切替 UI | ⚙️ モデル設定（STT / LLM）のみ。`PUT /api/models/stt|llm` で即保存 |
| 設定保存 | `ConfigManager.update()` → `save()` が `settings.toml` 全体を正規化して書き出す。`.bak` を退避 |

---

## 3. 設計（To-Be）

### 3.1 設定（既存キーのみ）

| 用途 | キー | 備考 |
|---|---|---|
| Live2D 表示 | `avatar.enabled` / `avatar.model_path` | `model_path` は `Live2DModels/...` または `live2d-models/...` の相対パス |
| RVC | `tts.voice_conversion.enabled` / `model_path` / `index_path` | パスは `models/*.pth` / `models/*.index` の相対パス（`/` 区切り） |

- 新規キー・新規セクションは追加しないため、`schema.ts` と `settings.default.toml` は変更しない。
- 保存は既存の `ConfigManager.update()`（案 A）。TOML は正規化され、コメントは失われる。直前の内容は `settings.toml.bak` に残る。
- RVC ワーカーは起動時に `settings.toml` の `[tts.voice_conversion]` を読むため、選択はワーカー再起動後も維持される。

### 3.2 共有型（`src/shared/protocol.ts`）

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

export interface ModelCatalog {
  stt: { /* 既存のまま */ };
  llm: { /* 既存のまま */ };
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
```

`ServerMessage` に次を追加する。

```ts
| { type: "avatar_config"; avatar: AvatarConfigPayload }
```

（`AvatarConfigPayload` は既存のまま。`protocol.ts` の「hello / avatar_config で配る」というコメントを実装で満たす。）

### 3.3 RVC モデルの列挙と index ペアリング

`src/backend/services/modelCatalog.ts` に追加する。

```ts
/** models/*.pth を列挙する（直下のみ） */
export function listRvcModels(modelsDir: string, prefix = "models"): RvcModelOption[];

/** `<name>.pth` に対応する index ファイル名を返す（無ければ空文字） */
export function pickRvcIndex(modelFileName: string, indexFileNames: string[]): string;
```

ペアリング規則（`docs/RVC_PLAN.md` §4.1 と同じ）:

1. `<name>.index`
2. `<name>_v2.index`
3. `<name>*.index`（該当が複数なら `localeCompare` で先頭）

- 拡張子の大文字小文字は無視する（`.PTH` / `.INDEX`）。
- 見つからなければ `index_path=""`（変換は動く。`index_rate` が効かないだけ）。
- `label` は拡張子を除いたファイル名、`sizeBytes` は `statSync`（失敗時 0）。
- 並び順は `label` の `localeCompare`。

例（実在する models/ の構成）:

| `.pth` | index |
|---|---|
| `imadaMio.pth` | `imadaMio_v2.index` |
| `guanguanV1.pth` | `guanguanV1.index` |
| `sachiyo-voice.pth` | `sachiyo-voice_v2.index` |
| `sachiyo-test.pth` | （なし） |

### 3.4 API

#### `GET /api/models`（拡張）

既存の `stt` / `llm` に `rvc` / `avatar` を追加する。どちらもディレクトリが無ければ空配列で 200 を返す（画面を壊さない）。

```json
{
  "rvc": {
    "enabled": true,
    "current": { "modelPath": "models/imadaMio.pth", "indexPath": "models/imadaMio_v2.index" },
    "models": [
      { "path": "models/imadaMio.pth", "indexPath": "models/imadaMio_v2.index", "label": "imadaMio", "sizeBytes": 55224320 }
    ]
  },
  "avatar": {
    "enabled": true,
    "current": "Live2DModels/hiyori_vts/hiyori.model3.json",
    "models": [
      {
        "path": "Live2DModels/hiyori_vts/hiyori.model3.json",
        "url": "/Live2DModels/hiyori_vts/hiyori.model3.json",
        "label": "hiyori_vts",
        "expressions": [],
        "motions": ["Idle", "M01", "M03", "M04", "M05", "M07", "M09", "M10"]
      }
    ]
  }
}
```

#### `PUT /api/models/avatar`

```json
{ "enabled": true, "modelPath": "Live2DModels/hiyori_vts/hiyori.model3.json" }
```

- `enabled` は必須の boolean（それ以外は 400）。
- `enabled=true` のとき `modelPath` は必須。`toUrlPath()` で正規化し、**`listAvatarModels(rootDir)` の結果と完全一致**したものだけ許可する。一致しなければ 400。
- `modelPath` 省略時は現在の `avatar.model_path` を使う（API 単体でも再選択できるように）。
- `enabled=false` のときは `avatar.enabled=false` だけ保存し、`model_path` は保持する。
- レスポンスは既存の `ModelUpdateResult`:

```json
{ "ok": true, "warnings": [], "services": { "llm": true, "tts": true, "stt": true }, "message": "見た目を hiyori_vts に切り替えました" }
```

#### `PUT /api/models/rvc`

```json
{ "enabled": true, "modelPath": "models/imadaMio.pth" }
```

- `enabled` は必須の boolean。
- `enabled=true` のとき `modelPath` は必須。
  - `.pth` 拡張子のみ許可。
  - `config.resolvePath(modelPath)` が存在し、**`models/` の実体パス配下**であること（`realpath` + `path.relative` で `..` 始まり・絶対パスを拒否）。シンボリックリンク経由の脱出も防ぐ。
  - 一覧の `listRvcModels()` から対応する index を再計算し、`index_path` に保存する。
  - 保存パスは `path.relative(rootDir, absolute)` を `/` 区切りにしたもの。
- `enabled=false` のときは `tts.voice_conversion.enabled=false` だけ保存し、パスは保持する。
- 保存後、`VoiceConversionService.preload()` を呼ぶ（下記）。失敗は 500 にせず `warnings` に積む。
- 進行中のターンがある場合は警告「進行中の読み上げの途中から新しい声になる場合があります」を追加する。
- index が見つからない場合は警告「index が見つかりません（index_rate は効きません）」を追加する。

#### ワーカーの事前ロード

`VoiceConversionService` に `preload(): Promise<void>` を追加する。

- `tts.voice_conversion` が無効、または `endpoint` / `model_path` が空なら何もしない。
- `POST ${endpoint}/model` に絶対パスの `{ model, index }` を送る。タイムアウトは 5 秒。
- 失敗したら throw し、呼び出し側（ApiRouter）が警告にする。
- ウォームアップ（初回推論 22.7 秒）は待たない。切替直後の最初の発話は遅くなる可能性があるため、メッセージで知らせる。

`ApiDeps` には任意の `voiceConversion?: { preload(): Promise<void> }` を追加する（テストでは未指定にしてネットワークを避ける）。`index.ts` で生成済みの `VoiceConversionService` を `AppServer` 経由で渡す。

### 3.5 反映と配信

#### Live2D: `avatar_config` の配信

`AppServer` が `config.onChange` を購読し、`avatar` セクションの JSON が変わったときだけ全クライアントへ配信する。

```ts
this.lastAvatar = JSON.stringify(this.deps.config.getAvatar());
this.offAvatar = this.deps.config.onChange(() => {
  const signature = JSON.stringify(this.deps.config.getAvatar());
  if (signature === this.lastAvatar) return;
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

- `PATCH /api/config` で `avatar.*` を変えた場合も同じ経路で反映される。
- 配信は `setImmediate`（API のレスポンス後）。例外は `logger.error` で受ける。
- `stop()` で購読を解除する。

#### クライアント側のリマウント

`app.ts` の `handleMessage` に `avatar_config` を追加し、`stage.mountAvatar(message.avatar)` を呼ぶ。

- `AvatarStage.mount()` / `StageView.mountAvatar()` は、実際に使ったレンダラ名 `"live2d" | "sprite" | "none"` を返すように変更する。
- `AvatarStage` に世代番号を追加する。`mount()` の開始時に採番し、`await` 後に世代が変わっていたら、そのレンダラを破棄して何もしない（連打・並行切替で古いモデルが残るのを防ぐ）。
- `hello.avatar.renderer === "live2d"` なのに実際が sprite だった場合、および `avatar_config` で同じことが起きた場合は、トーストで「この Live2D モデルは表示できませんでした（立ち絵に切り替えました）」を出す。チャットのみ（`?mode=chat`）ではアバターを意図的に出さないため `none` を返し、このトーストは出さない。
- 口パク（`LipSyncDriver`）は `stage.setMouth()` 経由なので再生成不要。
- ドロワーを開いている別タブは、`avatar_config` 受信時に一覧を再取得してセレクトの現在値を合わせる。

#### RVC: 次の発話から

- `VoiceConversionService.convert()` は毎回 `config.getTTS().voice_conversion` を読むため、保存後の次の文から新しいモデルが使われる。
- 読み上げ中の切替は許可するが、警告を出す（文の途中で声が変わり得る）。

#### 複数タブ

- Live2D は `avatar_config` で全タブ同期する。
- RVC は音声にのみ影響し、他タブのセレクトはドロワーを開き直したときに `GET /api/models` で同期する（v1 の許容事項）。

### 3.6 UI

#### マークアップ（`src/frontend/index.html`）

音声入力セクションの直後に追加する。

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

- 既存の `.settings-row` / `.settings-note` を再利用する（CSS 追加は原則不要）。
- `ChatView` に `avatarModel` / `voiceModel` / `characterModelNote` を追加する。

#### `CharacterPanel`（新規 `src/frontend/CharacterPanel.ts`）

`SettingsPanel` と同じ構造・作法にする。

- **読み込み**: ドロワーを開いたときに初回だけ `GET /api/models` を取得する。`MenuDrawer.onOpen(callback)` を追加し、`app.ts` から `characterPanel.load()` を呼ぶ。起動時の Ollama 呼び出しは増やさない。
- **変更**: セレクトの `change` で即時 `PUT`（A × 即時適用）。送信中は両方のセレクトを `disabled` にして二重送信を防ぐ。
  - Live2D: `value === ""` → `{ enabled: false }`、それ以外 → `{ enabled: true, modelPath: value }`
  - RVC: 同様に `/api/models/rvc` へ
- **結果**: トーストで `message`、注記に `warnings` を表示。`load()` で一覧を取り直す。失敗時も取り直して現在値へ戻す。
- **選択肢**:
  - Live2D: `（表示しない）` + モデル一覧。使用中は `ラベル（使用中）`。設定値が一覧に無ければ `（未検出）` を残す。
  - 声: `（声質変換なし）` + `.pth` 一覧。`ラベル（index: imadaMio_v2.index）` / `ラベル（index なし）`。
- **注記**:
  - 選択中の Live2D に `expressions` も `motions` も無い → 「このモデルは表情・モーションの定義がありません（口パクは動きます）」
  - 選択中の RVC に index が無い → 「index が見つかりません（index_rate は効きません）」
  - 一覧が空 → 「Live2D モデルがありません（`Live2DModels/` に配置してください）」「RVC モデルがありません（`models/*.pth` を配置してください）」
- **共通化**: `SettingsPanel` 内の `requestJson()` を `src/frontend/api.ts` へ移し、両パネルで共有する。

### 3.7 エラー処理・フォールバック

| 状況 | 挙動 |
|---|---|
| Live2D の読み込み失敗（moc3 v6 / Core 無し / 壊れた JSON） | `AvatarStage` が sprite へフォールバック。トーストで通知。設定は保存されたまま（次回接続で再試行） |
| Live2D モデルに表情・モーションが無い | `setExpression` / `playMotion` は既存どおり no-op。注記で知らせる。口パクは動く |
| RVC ワーカー未起動・`POST /model` 失敗 | 設定は保存。警告を表示。次の発話では `VoiceConversionService` が素の声へフォールバック（既存挙動） |
| index が無い | `index_path=""` で保存。警告を表示。変換は動く |
| RVC モデルが存在しない・`models/` 外・`.pth` 以外 | 400。設定は変更しない |
| Live2D パスが一覧に無い | 400。設定は変更しない |
| 現在値が一覧に無い（手動設定・削除済み） | `（未検出）` として表示し、勝手に消さない |
| モデル切替中に別の切替が来る | 最後の `PUT` が勝つ。`AvatarStage` の世代番号で古いマウントを破棄 |
| 読み上げ中に RVC を切り替える | 許可。文の途中で声が変わり得る旨を警告 |
| `settings.toml` のコメント | 既存方式どおり失われる。`.bak` に退避 |

---

## 4. テスト計画

### 4.1 新規・拡張するテスト

| ファイル | 内容 |
|---|---|
| `tests/model-catalog.test.ts` | `pickRvcIndex`: 完全一致 → `_v2` → glob の優先順、該当なし、大文字小文字。`listRvcModels`: 一時ディレクトリで `.pth` と index のペア、ラベル・サイズ・並び順、`.pth` 以外の除外 |
| `tests/api-models-avatar-rvc.test.ts`（新規） | `GET /api/models` に `rvc` / `avatar` が入る。avatar PUT の成功・一覧に無いパスの 400。rvc PUT の保存・index 自動ペアリング・`models/` 外の 400・`.txt` の 400・`enabled=false` でパス保持。`voiceConversion` 未注入時はネットワークを叩かない |
| `tests/voice-conversion.test.ts` | `preload()` が `/model` に絶対パスを送る。無効・endpoint 空・model 空では送らない。失敗時に throw。タイムアウト（fake fetch） |
| `tests/app-server.test.ts` | `PATCH /api/config` で `avatar.model_path` を変えると `avatar_config` が WS で配られ、`renderer` / `modelUrl` が新しいモデルになる。`avatar` 以外の変更では配られない |
| `tests/frontend-script.test.ts` | `ELEMENT_IDS` に `avatarModel` / `voiceModel` / `characterModelNote` を追加。`CATALOG` に `rvc` / `avatar` を追加。ドロワーを開くと `GET /api/models` を取得してセレクトが埋まる。変更で `PUT /api/models/avatar|rvc` が正しい body で送られる。`avatar_config` を受信して落ちない |

### 4.2 既存テストへの影響

- `config-defaults.test.ts` / `config-avatar.test.ts` / `avatar-payload.test.ts` は設定キーを増やさないため変更不要。
- `api-models-stt.test.ts` など `createApiRouter` を直接呼ぶテストは、`voiceConversion` を任意項目にするため**変更不要**。
- `frontend-script.test.ts` の `CATALOG` は `rvc` / `avatar` が無いと `CharacterPanel.render()` が落ちるため、必ず更新する。
- アバターの `mount` 戻り値変更に伴う型エラーがないことを `typecheck` で確認する。

### 4.3 手動確認

1. `npm run verify` が緑。
2. `.\start.bat` 起動 → ハンバーガーメニューに「見た目・声」が出る。
3. Live2D を `hiyori_vts` → `sachii_face2` に変更 → 全タブが即座に切り替わる。`sachii_face`（moc3 v6）を選ぶと sprite + トーストになる。
4. RVC を `imadaMio` → `sachiyo-voice` に変更 → `settings.toml` の `[tts.voice_conversion]` が更新され、次の発話で声が変わる。index がペアリングされている。
5. `（声質変換なし）` で素の TTS の声に戻る。
6. アプリを再起動して選択が維持される。
7. `settings.toml.bak` に変更前の内容が残っている。

---

## 5. 実装ステップ（TDD）

1. **共有型と純粋ロジック**
   - `protocol.ts` に `RvcModelOption` / `ModelCatalog.rvc|avatar` / `avatar_config` を追加
   - `modelCatalog.ts` に `pickRvcIndex()` / `listRvcModels()` を追加
   - `tests/model-catalog.test.ts` を先に書いて緑にする
2. **RVC 事前ロード**
   - `VoiceConversionService.preload()` と `ApiDeps.voiceConversion?` を追加
   - `tests/voice-conversion.test.ts` を追加
3. **API**
   - `GET /api/models` の拡張、`PUT /api/models/avatar` / `PUT /api/models/rvc` を追加
   - `tests/api-models-avatar-rvc.test.ts` を追加
4. **Live2D の即時配信**
   - `AppServer` の `avatar` 変化検知と `avatar_config` broadcast、`stop()` での解除
   - `tests/app-server.test.ts` に配信テストを追加
5. **フロント UI**
   - `index.html` / `ChatView` に要素追加、`CharacterPanel.ts` と `api.ts` を追加、`SettingsPanel` の `requestJson` を共通化
   - `MenuDrawer.onOpen()` と `app.ts` の配線
   - `tests/frontend-script.test.ts` を更新
6. **即時リマウント**
   - `AvatarStage.mount()` / `StageView.mountAvatar()` の戻り値と世代番号
   - `app.ts` の `avatar_config` 処理とフォールバックのトースト
   - `tests/frontend-script.test.ts` に受信テストを追加
7. **ドキュメントと検証**
   - README / `docs/REDESIGN.md` / `docs/RVC_PLAN.md` / `AGENTS.md` / `docs/TODO.md`
   - `npm run verify`

---

## 6. 変更ファイル一覧

| 種別 | ファイル |
|---|---|
| 変更 | `src/shared/protocol.ts` |
| 変更 | `src/backend/services/modelCatalog.ts` |
| 変更 | `src/backend/services/VoiceConversionService.ts` |
| 変更 | `src/backend/server/ApiRouter.ts` |
| 変更 | `src/backend/server/AppServer.ts` |
| 変更 | `src/backend/index.ts`（`VoiceConversionService` を `AppServer` へ渡す） |
| 変更 | `src/frontend/index.html` |
| 変更 | `src/frontend/ChatView.ts` |
| 変更 | `src/frontend/MenuDrawer.ts` |
| 変更 | `src/frontend/SettingsPanel.ts`（`requestJson` を共通化） |
| 変更 | `src/frontend/app.ts` |
| 変更 | `src/frontend/StageView.ts` |
| 変更 | `src/frontend/avatar/AvatarStage.ts` |
| 新規 | `src/frontend/CharacterPanel.ts` |
| 新規 | `src/frontend/api.ts` |
| 新規 | `tests/api-models-avatar-rvc.test.ts` |
| 変更 | `tests/model-catalog.test.ts` |
| 変更 | `tests/voice-conversion.test.ts` |
| 変更 | `tests/app-server.test.ts` |
| 変更 | `tests/frontend-script.test.ts` |
| 変更 | `README.md` / `docs/REDESIGN.md` / `docs/RVC_PLAN.md` / `AGENTS.md` / `docs/TODO.md` |

変更しないもの: `src/backend/config/schema.ts`、`config/settings.default.toml`、`src/backend/services/avatarCatalog.ts`（一覧は既存を利用）。

---

## 7. ドキュメント更新

- **README**: ハンバーガーメニューからのモデル切替手順、`.pth` / `.index` の置き場所、index 自動ペアリング、フォールバックの説明。`settings.toml` が正規化される既存の注意も再掲。
- **docs/REDESIGN.md**: アバター / TTS のモデル選択 UI と `avatar_config` の項を追加。
- **docs/RVC_PLAN.md**: 「画面から RVC モデルを切り替える」を実装済みに更新（詳細は本設計書へリンク）。
- **AGENTS.md**:
  - 12 章に「Live2D の切替は `avatar_config` 配信 + 世代番号」「RVC は `.pth` から index を自動ペアリングし、`models/` 配下のみ許可」を追記
  - 「現在の状態」にモデル選択 UI を追記
- **docs/TODO.md**: 関連項目があれば完了として削除。なければ「現在の実装状況」に追記。

---

## 8. リスク・除外事項

| リスク | 対応 |
|---|---|
| `settings.toml` のコメントが失われる | 既存方式（案 A）を採用。`.bak` に退避。コメント保持は別タスク |
| RVC 切替直後の初回発話が約 20 秒遅い | `POST /model` でロードだけ先行。ウォームアップは待たず、メッセージで注意喚起 |
| Live2D モデルごとに表情・モーション名が違う | 共通マッピングのまま no-op を許容し、注記で知らせる。モデル別対応は非ゴール |
| 連続切替で古いマウントが残る | `AvatarStage` の世代番号で破棄 |
| `models/` 外の `.pth` をロードさせる | `realpath` + `path.relative` で封じ込め。拡張子も検証 |
| フロントのテスト harness が新要素で落ちる | `ELEMENT_IDS` と `CATALOG` を同時に更新 |
| 複数タブの RVC セレクトが古い | v1 の許容事項。ドロワー再表示時に同期。必要になれば `model_selection` ブロードキャストを追加 |
