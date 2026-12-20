import express, { Express, NextFunction, Request, Response } from "express";
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as path from "path";
import type { ModelSelection, ServerMessage, ServiceStatus } from "../../shared/protocol";
import type { LanguageMode } from "../../shared/i18n/languagePack";
import type { AvatarModelInfo } from "../../shared/avatar/modelCatalog";
import { ConfigManager } from "../config/ConfigManager";
import { ConversationPipeline } from "../conversation/ConversationPipeline";
import { Logger } from "../core/logger";
import { AudioIO, LanguageModel, SpeechToText, TextToSpeech } from "../core/ports";
import { CharacterService } from "../services/CharacterService";
import { AVATAR_MODEL_DIRS, VRM_MODEL_DIRS, listAvatarModels } from "../services/avatarCatalog";
import { createApiRouter } from "./ApiRouter";
import { buildAvatarPayload } from "./avatarPayload";
import { ServiceMonitor } from "./ServiceMonitor";
import { WsHub } from "./WsHub";

// 型定義パッケージ（@types/cors）への依存を避けるため require で読み込む
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cors = require("cors") as () => express.RequestHandler;

export interface AppServerDeps {
  config: ConfigManager;
  pipeline: ConversationPipeline;
  audio: AudioIO;
  llm: LanguageModel;
  stt: SpeechToText;
  tts: TextToSpeech;
  character: CharacterService;
  logger: Logger;
  version: string;
  port: number;
  /** HTTPS の証明書と鍵（未指定なら HTTP で待ち受ける） */
  tls?: { key: Buffer; cert: Buffer };
  /** 待受アドレス（未指定なら全インターフェース = LAN からアクセス可能） */
  host?: string;
  /** 静的ファイル配信ディレクトリ（存在するものだけ使う） */
  frontendDirs: string[];
  /** ブラウザ再生の完了通知を受け取る先（P1 で WsPlaybackSink を渡す） */
  playbackAck?: { resolveDone(utteranceId: string, ok?: boolean, clientId?: string): void };
  /** RVC の事前ロード（モデル切替 API 用） */
  voiceConversion?: { preload(): Promise<void> };
}

/** HTTP + WebSocket サーバー。DI されたサービス群を配線するだけの薄い層。 */
export class AppServer {
  private readonly app: Express;
  private readonly server: http.Server;
  private readonly logger: Logger;
  private readonly startedAt = Date.now();
  private hub: WsHub | null = null;
  /** 依存サービスの疎通（定期更新） */
  private readonly services: ServiceMonitor;
  /** 言語切り替えの検出用（config.onChange の購読） */
  private lastLanguage: LanguageMode = "ja";
  private offConfig: (() => void) | null = null;
  /** アバター設定の変化検出用 */
  private lastAvatar = "";
  private offAvatar: (() => void) | null = null;

  constructor(private readonly deps: AppServerDeps) {
    this.logger = deps.logger ?? new Logger("Server");
    this.services = new ServiceMonitor({
      llm: deps.llm,
      tts: deps.tts,
      stt: deps.stt,
      logger: this.logger,
    });
    this.app = express();
    this.app.disable("x-powered-by");
    this.app.use(cors());
    this.app.use(express.json({ limit: "1mb" }));

    this.mountStatic();
    this.app.use(
      "/api",
      createApiRouter({
        config: deps.config,
        pipeline: deps.pipeline,
        audio: deps.audio,
        llm: deps.llm,
        character: deps.character,
        serviceMonitor: this.services,
        version: deps.version,
        startedAt: this.startedAt,
        voiceConversion: deps.voiceConversion,
      })
    );

    // 404（API 以外）は JSON で返す
    this.app.use((req, res) => {
      res.status(404).json({ error: `見つかりません: ${req.method} ${req.path}` });
    });

    this.app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
      this.logger.error("リクエスト処理でエラー", error);
      if (res.headersSent) {
        return;
      }
      res.status(500).json({ error: error.message });
    });

    this.server = this.deps.tls
      ? https.createServer({ key: this.deps.tls.key, cert: this.deps.tls.cert }, this.app)
      : http.createServer(this.app);
  }

  private mountStatic(): void {
    const dirs = this.deps.frontendDirs.filter((dir) => fs.existsSync(dir));
    for (const dir of dirs) {
      this.app.use(
        express.static(dir, {
          etag: false,
          lastModified: false,
          setHeaders: (res) => {
            // ビルドし直した JS/CSS をブラウザがキャッシュしないようにする
            res.setHeader("Cache-Control", "no-store");
          },
        })
      );
    }

    this.app.get("/", (_req, res) => {
      const index = dirs.map((dir) => path.join(dir, "index.html")).find((file) => fs.existsSync(file));
      if (index) {
        res.sendFile(index);
        return;
      }
      res.status(404).send("UI が見つかりません。`npm run build` を実行してください。");
    });

    if (dirs.length === 0) {
      this.logger.warn("フロントエンドのディレクトリが見つかりません（npm run build を実行してください）");
    }

    // 立ち絵などのユーザーアセット（任意）。無ければ何もしない
    const avatarAssets = path.join(this.deps.config.rootDir, "assets", "avatar");
    if (fs.existsSync(avatarAssets)) {
      this.app.use(
        "/avatar-assets",
        express.static(avatarAssets, { etag: false, lastModified: false })
      );
      this.logger.info(`アバター素材を配信します: ${path.relative(this.deps.config.rootDir, avatarAssets)}`);
    }

    // Live2D モデル（`live2d-models/` と `Live2DModels/`）を実際のディレクトリ名で配信する
    for (const dirName of AVATAR_MODEL_DIRS) {
      const modelDir = path.join(this.deps.config.rootDir, dirName);
      if (!fs.existsSync(modelDir)) {
        continue;
      }
      this.app.use(
        `/${dirName}`,
        express.static(modelDir, { etag: false, lastModified: false })
      );
      this.logger.info(`Live2D モデルを配信します: ${dirName}`);
    }

    // VRM モデル（`vroid-models/`）を配信する
    for (const dirName of VRM_MODEL_DIRS) {
      const modelDir = path.join(this.deps.config.rootDir, dirName);
      if (!fs.existsSync(modelDir)) {
        continue;
      }
      this.app.use(
        `/${dirName}`,
        express.static(modelDir, { etag: false, lastModified: false })
      );
      this.logger.info(`VRM モデルを配信します: ${dirName}`);
    }

    // Cubism Core（`scripts/setup-live2d.ps1` で取得。無ければ 404 になり sprite へ落ちる）
    const live2dCore = path.join(this.deps.config.rootDir, "vendor", "live2d");
    if (fs.existsSync(live2dCore)) {
      this.app.use(
        "/live2d-core",
        express.static(live2dCore, { etag: false, lastModified: false })
      );
      this.logger.info("Live2D Core を配信します: vendor/live2d");
    }
  }

  /** WsHub の hello で使うサービス疎通状態（直近の定期確認結果） */
  serviceStatus(): ServiceStatus {
    return this.services.current;
  }

  /** 疎通状態を今すぐ確認し直す（モデル切替の直後に画面の 🟢/🔴 を更新する） */
  refreshServices(): Promise<ServiceStatus> {
    return this.services.refresh();
  }

  /** 全クライアントへ配信する（`tts_audio` は WsHub が primary のみに絞る） */
  broadcast(message: ServerMessage): boolean {
    this.hub?.broadcast(message);
    return this.hub !== null;
  }

  /** 音声を鳴らせるクライアントが接続しているか */
  hasPrimaryClient(): boolean {
    return this.hub?.hasPrimaryClient() ?? false;
  }

  /** 音声（`tts_audio`）を primary へ送る。戻り値は送信先のクライアント ID（送れなければ null） */
  sendToPrimary(message: ServerMessage): string | null {
    return this.hub?.sendToPrimary(message) ?? null;
  }

  /** 再生を確認できなかったクライアントを音声出力担当から外す（別クライアントへ切り替わる） */
  demoteAudioClient(clientId: string): void {
    this.hub?.demoteAudio(clientId);
  }

  /** hello に載せる現在のモデル情報（画面の表示用） */
  private modelSelection(): ModelSelection {
    const sttConfig = this.deps.config.getSTT();
    const ttsEngine = this.deps.config.getTtsEngineName();
    return {
      stt: { engine: sttConfig.engine, label: this.deps.stt.describe?.() ?? sttConfig.engine },
      llm: { model: this.deps.config.getLLM().model },
      tts: {
        engine: ttsEngine,
        label: this.deps.tts.describe?.() ?? ttsEngine,
      },
    };
  }

  /** 言語切り替えを全クライアントへ通知する（キャラクター表示も更新する） */
  private notifyLanguage(language: LanguageMode = this.deps.config.getLanguage()): void {
    const character = this.deps.character.get(language);
    this.broadcast({
      type: "language",
      language,
      character: { name: character.name, label: character.label },
    });
  }

  /** アバターのモデル候補（失敗しても配信は続ける） */
  private avatarModels(): AvatarModelInfo[] {
    try {
      return listAvatarModels(this.deps.config.rootDir);
    } catch (error) {
      this.logger.warn("アバターモデルの列挙に失敗しました", error);
      return [];
    }
  }

  async start(): Promise<void> {
    this.services.start();

    this.hub = new WsHub({
      server: this.server,
      pipeline: this.deps.pipeline,
      config: this.deps.config,
      character: this.deps.character,
      version: this.deps.version,
      serviceStatus: () => this.services.current,
      models: () => this.modelSelection(),
      onAudioPlaybackDone: (utteranceId, ok, clientId) =>
        this.deps.playbackAck?.resolveDone(utteranceId, ok, clientId),
    });

    // 言語モードの変更を全クライアントへ通知する（UI の切替表示・キャラクター名の更新）
    this.lastLanguage = this.deps.config.getLanguage();
    this.offConfig = this.deps.config.onChange(() => {
      const language = this.deps.config.getLanguage();
      if (language === this.lastLanguage) {
        return;
      }
      this.lastLanguage = language;
      // character.reload() が終わってから配る（PATCH /api/config は update → reload の順のため）。
      // setImmediate に移すと ApiRouter の try/catch の外に出るため、ここで例外を捕まえて
      // 通知の失敗でプロセスを落とさないようにする。
      setImmediate(() => {
        try {
          this.notifyLanguage(language);
        } catch (error) {
          this.logger.error("言語の通知に失敗しました", error);
        }
      });
    });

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

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.removeListener("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.server.removeListener("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      if (this.deps.host) {
        this.server.listen(this.deps.port, this.deps.host);
      } else {
        this.server.listen(this.deps.port);
      }
    });

    const scheme = this.deps.tls ? "https" : "http";
    this.logger.info(
      `${scheme.toUpperCase()} + WebSocket サーバー起動: ${scheme}://localhost:${this.deps.port}`
    );
  }

  async stop(): Promise<void> {
    this.services.stop();
    this.offConfig?.();
    this.offConfig = null;
    this.offAvatar?.();
    this.offAvatar = null;
    if (this.hub) {
      await this.hub.dispose();
      this.hub = null;
    }
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
    this.logger.info("サーバーを停止しました");
  }
}
