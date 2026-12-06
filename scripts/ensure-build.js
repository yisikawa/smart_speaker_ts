/**
 * ビルド成果物（`dist/`）がソースより古ければ `npm run build` を実行する。
 *
 * 背景: `dist/` は gitignore のため、`git pull` ではビルド成果物が更新されない。
 * 旧 `start.bat` は「`dist/backend/index.js` が存在するか」だけで判定していたため、
 * 一度ビルドした端末では `src/frontend/style.css` などの変更が古い `dist/frontend/` に
 * 隠れて反映されなかった（サーバーは `dist/frontend` → `src/frontend` の順で配信する）。
 *
 * `src/` 配下とビルド設定の最新 mtime を、必須成果物の最も古い mtime と比較する。
 * `fs.copyFileSync` は mtime を引き継ぐため、コピー直後は「同時刻」= 最新とみなす。
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

/** ビルドで必ず生成されるファイル（1 つでも欠けたらビルド） */
const REQUIRED_OUTPUTS = [
  path.join("dist", "backend", "index.js"),
  path.join("dist", "frontend", "app.js"),
  path.join("dist", "frontend", "index.html"),
  path.join("dist", "frontend", "style.css"),
  path.join("dist", "frontend", "live2d.js"),
  path.join("dist", "frontend", "vrm.js"),
];

/**
 * 鮮度判定の基準にする「ビルド時刻を反映する」出力。
 * HTML / CSS は `fs.copyFileSync` がソースの mtime を引き継ぐため、基準に含めると
 * ソースを編集した後は毎回「成果物が古い」と誤判定してビルドが止まらなくなる。
 */
const STAMP_OUTPUTS = [
  path.join("dist", "backend", "index.js"),
  path.join("dist", "frontend", "app.js"),
  path.join("dist", "frontend", "live2d.js"),
  path.join("dist", "frontend", "vrm.js"),
];

/** `src/` 以外でビルド結果に影響するファイル（存在するものだけ見る） */
const EXTRA_INPUTS = [
  path.join("scripts", "build.js"),
  "tsconfig.json",
  "tsconfig.frontend.json",
  "package.json",
];

/** `dir` 配下のファイルを再帰的に列挙する（相対パス） */
function collectFiles(rootDir, relativeDir, out = []) {
  const absoluteDir = path.join(rootDir, relativeDir);
  if (!fs.existsSync(absoluteDir)) {
    return out;
  }
  for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
    const child = path.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(rootDir, child, out);
    } else if (entry.isFile()) {
      out.push(child);
    }
  }
  return out;
}

/** ソースと成果物の mtime を比較して、ビルドが必要か返す */
function evaluateFreshness({ rootDir = ROOT } = {}) {
  for (const relativePath of REQUIRED_OUTPUTS) {
    if (!fs.existsSync(path.join(rootDir, relativePath))) {
      return { needsBuild: true, reason: `ビルド成果物がありません: ${relativePath}` };
    }
  }

  let oldestOutput = null;
  for (const relativePath of STAMP_OUTPUTS) {
    const stat = fs.statSync(path.join(rootDir, relativePath));
    if (!oldestOutput || stat.mtimeMs < oldestOutput.mtimeMs) {
      oldestOutput = { relativePath, mtimeMs: stat.mtimeMs };
    }
  }

  const inputs = collectFiles(rootDir, "src");
  for (const relativePath of EXTRA_INPUTS) {
    if (fs.existsSync(path.join(rootDir, relativePath))) {
      inputs.push(relativePath);
    }
  }

  let newestInput = null;
  for (const relativePath of inputs) {
    const stat = fs.statSync(path.join(rootDir, relativePath));
    if (!newestInput || stat.mtimeMs > newestInput.mtimeMs) {
      newestInput = { relativePath, mtimeMs: stat.mtimeMs };
    }
  }

  // 入力が無い（src も設定も無い）なら判断材料が無いので、成果物があれば最新とみなす
  if (newestInput && newestInput.mtimeMs > oldestOutput.mtimeMs) {
    return {
      needsBuild: true,
      reason: `ソースがビルド成果物より新しいです: ${newestInput.relativePath}`,
    };
  }
  return { needsBuild: false, reason: "" };
}

/** 既定のビルド実行（npm run build） */
function runNpmBuild(rootDir) {
  // Windows の npm は .cmd のため shell 経由で起動する（引数は固定文字列）
  const command = "npm run build";
  const result = spawnSync(command, {
    cwd: rootDir,
    stdio: "inherit",
    shell: true,
  });
  return result.status ?? 1;
}

/**
 * 必要ならビルドを実行して終了コードを返す。
 * `runBuild` はテスト用に差し替えられる。
 */
function ensureBuild({ rootDir = ROOT, runBuild = () => runNpmBuild(rootDir), log = () => {} } = {}) {
  const verdict = evaluateFreshness({ rootDir });
  if (!verdict.needsBuild) {
    log("[build] ビルド成果物は最新です");
    return 0;
  }
  log(`[build] ${verdict.reason}。ビルドします...`);
  return runBuild();
}

function main() {
  const code = ensureBuild({ log: (message) => console.log(message) });
  if (code !== 0) {
    console.error("[build] ビルドに失敗しました。");
  }
  process.exitCode = code;
}

module.exports = { REQUIRED_OUTPUTS, EXTRA_INPUTS, evaluateFreshness, ensureBuild, main };

if (require.main === module) {
  main();
}
