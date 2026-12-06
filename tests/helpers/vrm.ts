/** テスト用の最小 GLB（JSON チャンクのみ）を作る */

export interface VrmGlbOptions {
  name?: string;
  authors?: string[];
  expressions?: string[];
  specVersion?: string;
}

export function makeGlbWithJson(json: string): Buffer {
  const jsonBytes = Buffer.from(json, "utf-8");
  const padded = Buffer.alloc(Math.ceil(jsonBytes.length / 4) * 4, 0x20);
  jsonBytes.copy(padded);

  const header = Buffer.alloc(20);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + padded.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);

  return Buffer.concat([header, padded]);
}

export function makeVrmGlb(options: VrmGlbOptions = {}): Buffer {
  return makeGlbWithJson(
    JSON.stringify({
      extensions: {
        VRMC_vrm: {
          specVersion: options.specVersion ?? "1.0",
          meta: {
            name: options.name ?? "",
            authors: options.authors ?? [],
          },
          expressions: {
            preset: Object.fromEntries(
              (options.expressions ?? []).map((name) => [name, {}])
            ),
          },
        },
      },
    })
  );
}
