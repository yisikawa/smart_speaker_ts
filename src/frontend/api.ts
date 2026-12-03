/**
 * モデル設定 API の共通クライアント。
 * 失敗時はサーバーの `error` 文言を投げる。
 */
export async function requestJson<T>(
  method: "GET" | "PUT",
  path: string,
  body?: unknown
): Promise<T> {
  if (typeof fetch !== "function") {
    throw new Error(
      "この環境ではモデル設定を取得できません（start.bat で起動して、表示された URL を開いてください）"
    );
  }
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed: unknown = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(
        `${path} が見つかりません。起動中のサーバーが古いままの可能性があります（アプリを再起動してください）`
      );
    }
    const message = (parsed as { error?: string } | null)?.error;
    throw new Error(message ?? `${path} が ${response.status} を返しました`);
  }
  return parsed as T;
}
