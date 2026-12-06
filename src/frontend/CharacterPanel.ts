import type { ModelCatalog, ModelUpdateResult } from "../shared/protocol";
import { errorText } from "../shared/errorText";
import { requestJson } from "./api";
import type { ChatView } from "./ChatView";

/**
 * ドロワーの「見た目・声」（Live2D / RVC）セレクト。
 *
 * - 一覧はドロワーを開いたときに初回だけ取得する（起動時の Ollama 呼び出しを増やさない）
 * - 変更は即時保存（`PUT /api/models/avatar|rvc`）。結果と warnings を注記に出す
 */
export class CharacterPanel {
  private catalog: ModelCatalog | null = null;
  private loading = false;
  private loaded = false;
  private warnings: string[] = [];

  constructor(
    private readonly view: ChatView,
    private readonly onMotion: (name: string) => void = () => undefined
  ) {}

  bind(): void {
    this.view.avatarModel.addEventListener("change", () => void this.applyAvatar());
    this.view.voiceModel.addEventListener("change", () => void this.applyRvc());
    this.view.avatarMotion.addEventListener("change", () => {
      const name = this.view.avatarMotion.value;
      if (name) {
        this.onMotion(name);
      }
      this.view.avatarMotion.value = "";
    });
  }

  /** 一覧を取得してセレクトへ反映する（force=false なら初回だけ） */
  async load(force = false): Promise<void> {
    if (this.loading || (this.loaded && !force)) {
      return;
    }
    this.loading = true;
    try {
      this.catalog = await requestJson<ModelCatalog>("GET", "/api/models");
      this.loaded = true;
      this.render();
    } catch (error) {
      this.view.showToast(`モデル一覧を取得できませんでした: ${errorText(error)}`, "error");
    } finally {
      this.loading = false;
    }
  }

  /** 別タブの切替（avatar_config）を受けたときに、開いているパネルだけ追従する */
  refresh(): void {
    if (this.loaded) {
      void this.load(true);
    }
  }

  private render(): void {
    const catalog = this.catalog;
    if (!catalog) {
      return;
    }
    const view = this.view;

    const avatarModels = catalog.avatar?.models ?? [];
    const avatarCurrent = catalog.avatar?.current ?? "";
    const avatarOptions = [{ value: "", label: "（表示しない）" }];
    for (const model of avatarModels) {
      const label = model.kind === "vrm" ? `${model.label}（VRM）` : model.label;
      avatarOptions.push({
        value: model.path,
        label:
          model.path === avatarCurrent && catalog.avatar?.enabled
            ? `${label}（使用中）`
            : label,
      });
    }
    view.setSelectOptions(
      view.avatarModel,
      avatarOptions,
      catalog.avatar?.enabled ? avatarCurrent : ""
    );

    const rvcModels = catalog.rvc?.models ?? [];
    const rvcCurrent = catalog.rvc?.current?.modelPath ?? "";
    const rvcOptions = [{ value: "", label: "（声質変換なし）" }];
    for (const model of rvcModels) {
      const index = model.indexPath
        ? `index: ${model.indexPath.split("/").pop()}`
        : "index なし";
      rvcOptions.push({ value: model.path, label: `${model.label}（${index}）` });
    }
    view.setSelectOptions(
      view.voiceModel,
      rvcOptions,
      catalog.rvc?.enabled ? rvcCurrent : ""
    );

    view.setCharacterModelNote(this.buildNote());
  }

  private buildNote(): string | null {
    const catalog = this.catalog;
    if (!catalog) {
      return null;
    }
    const notes = [...this.warnings];
    const avatarModels = catalog.avatar?.models ?? [];
    const rvcModels = catalog.rvc?.models ?? [];

    if (avatarModels.length === 0) {
      notes.push("アバターモデルがありません（Live2DModels/ または vroid-models/ に配置してください）");
    }
    if (rvcModels.length === 0) {
      notes.push("RVC モデルがありません（models/*.pth を配置してください）");
    }

    const avatar = avatarModels.find((model) => model.path === this.view.avatarModel.value);
    if (
      avatar &&
      avatar.kind === "live2d" &&
      avatar.expressions.length === 0 &&
      avatar.motions.length === 0
    ) {
      notes.push("このモデルは表情・モーションの定義がありません（口パクは動きます）");
    }

    const rvc = rvcModels.find((model) => model.path === this.view.voiceModel.value);
    if (rvc && !rvc.indexPath) {
      notes.push("index が見つかりません（index_rate は効きません）");
    }

    return notes.length > 0 ? notes.join(" / ") : null;
  }

  private async applyAvatar(): Promise<void> {
    const value = this.view.avatarModel.value;
    await this.send(
      "/api/models/avatar",
      value ? { enabled: true, modelPath: value } : { enabled: false },
      value ? "見た目を切り替えています…" : "表示を止めています…"
    );
  }

  private async applyRvc(): Promise<void> {
    const value = this.view.voiceModel.value;
    await this.send(
      "/api/models/rvc",
      value ? { enabled: true, modelPath: value } : { enabled: false },
      value ? "声を切り替えています…" : "声質変換を止めています…"
    );
  }

  private async send(path: string, body: unknown, pendingNote: string): Promise<void> {
    const view = this.view;
    view.avatarModel.disabled = true;
    view.voiceModel.disabled = true;
    this.warnings = [];
    view.setCharacterModelNote(pendingNote);
    try {
      const result = await requestJson<ModelUpdateResult>("PUT", path, body);
      this.warnings = result.warnings;
      view.showToast(result.message, "info");
      await this.load(true);
    } catch (error) {
      view.showToast(errorText(error), "error");
      await this.load(true);
    } finally {
      view.avatarModel.disabled = false;
      view.voiceModel.disabled = false;
    }
  }
}
