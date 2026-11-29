import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { PROJECT_ROOT, createTempDir } from "./helpers/project";

/**
 * `scripts/ensure-build.js` の回帰テスト。
 *
 * 背景: `dist/` は gitignore のため、他端末で `git pull` してもビルド成果物は更新されない。
 * `start.bat` が「dist/backend/index.js の有無」だけで判定していたため、一度ビルドした端末では
 * `src/frontend/style.css` の変更が古い `dist/frontend/style.css` に隠れて反映されなかった。
 * 起動時にソースと成果物の mtime を比較し、古ければ自動でビルドする。
 */
const ensureBuildPath = path.join(PROJECT_ROOT, "scripts", "ensure-build.js");
const ensureBuild = require(ensureBuildPath) as {
  REQUIRED_OUTPUTS: string[];
  evaluateFreshness(options: { rootDir: string }): { needsBuild: boolean; reason: string };
  ensureBuild(options: { rootDir: string; runBuild: () => number }): number;
};

const SRC_TIME = 1_000_000;
const OUT_TIME = 1_000_100;

/** `fs.copyFileSync` が mtime を引き継ぐ出力（HTML / CSS のコピー） */
const COPIED_OUTPUTS = [path.join("dist", "frontend", "index.html"), path.join("dist", "frontend", "style.css")];

/** ソース（古い）と成果物（新しい）が揃った一時プロジェクトを作る */
function makeFreshProject(): {
  dir: string;
  write(relativePath: string, seconds: number): void;
  cleanup(): void;
} {
  const { dir, cleanup } = createTempDir("sumika-build-");
  const write = (relativePath: string, seconds: number): void => {
    const file = path.join(dir, relativePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "dummy");
    fs.utimesSync(file, seconds, seconds);
  };

  for (const input of [
    "src/frontend/style.css",
    "src/frontend/app.ts",
    "src/backend/index.ts",
    "scripts/build.js",
    "tsconfig.json",
    "tsconfig.frontend.json",
    "package.json",
  ]) {
    write(input, SRC_TIME);
  }
  for (const output of ensureBuild.REQUIRED_OUTPUTS) {
    write(output, OUT_TIME);
  }
  // コピーされた HTML / CSS はソースの mtime を引き継ぐ（生成物より古く見える）
  for (const output of COPIED_OUTPUTS) {
    write(output, SRC_TIME);
  }

  return { dir, write, cleanup };
}

test("成果物が欠けていればビルドが必要になる", () => {
  const project = makeFreshProject();
  try {
    fs.rmSync(path.join(project.dir, "dist", "frontend", "app.js"));

    const result = ensureBuild.evaluateFreshness({ rootDir: project.dir });
    assert.equal(result.needsBuild, true);
    assert.match(result.reason, /app\.js/);
  } finally {
    project.cleanup();
  }
});

test("ソースが成果物より新しければビルドが必要になる", () => {
  const project = makeFreshProject();
  try {
    project.write("src/frontend/style.css", OUT_TIME + 100);

    const result = ensureBuild.evaluateFreshness({ rootDir: project.dir });
    assert.equal(result.needsBuild, true);
    assert.match(result.reason, /style\.css/);
  } finally {
    project.cleanup();
  }
});

test("成果物がソースより新しければビルドは不要になる", () => {
  const project = makeFreshProject();
  try {
    const result = ensureBuild.evaluateFreshness({ rootDir: project.dir });
    assert.equal(result.needsBuild, false);
  } finally {
    project.cleanup();
  }
});

test("コピーされた静的ファイルが古く見えても、ソース変更が無ければ再ビルドしない", () => {
  const project = makeFreshProject();
  try {
    // package.json だけ src より後・ビルド完了より前に更新された状態（編集→ビルド直後に相当）。
    // コピーされた HTML / CSS は mtime を引き継ぐため、これを鮮度基準にすると毎回ビルドになる。
    project.write("package.json", SRC_TIME + 50);

    const result = ensureBuild.evaluateFreshness({ rootDir: project.dir });
    assert.equal(result.needsBuild, false);
  } finally {
    project.cleanup();
  }
});

test("ensureBuild は最新なら runBuild を呼ばない", () => {
  const project = makeFreshProject();
  try {
    let calls = 0;
    const code = ensureBuild.ensureBuild({
      rootDir: project.dir,
      runBuild: () => {
        calls += 1;
        return 0;
      },
    });

    assert.equal(code, 0);
    assert.equal(calls, 0);
  } finally {
    project.cleanup();
  }
});

test("ensureBuild は古ければ runBuild を 1 回だけ呼び、その終了コードを返す", () => {
  const project = makeFreshProject();
  try {
    project.write("src/frontend/style.css", OUT_TIME + 100);

    let calls = 0;
    const code = ensureBuild.ensureBuild({
      rootDir: project.dir,
      runBuild: () => {
        calls += 1;
        return 7;
      },
    });

    assert.equal(code, 7);
    assert.equal(calls, 1);
  } finally {
    project.cleanup();
  }
});
