/** VRM のカメラ配置を決める純粋ロジック */

export interface VrmFramingInput {
  /** モデルのバウンディングボックスの高さ（ワールド単位） */
  modelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** 垂直画角（度） */
  fovDeg: number;
  /** ステージ高さに対するモデルの高さ（例 0.92） */
  heightRatio: number;
  /** avatar.scale */
  scale: number;
  /** モデル中心の画面 x（0..1） */
  offsetX: number;
  /** モデル中心の画面 y（0..1） */
  offsetY: number;
}

export interface VrmFraming {
  /** カメラ z（モデル中心は原点、カメラは (0, 0, distance)） */
  distance: number;
  /** モデル中心のワールド x */
  modelX: number;
  /** モデル中心のワールド y */
  modelY: number;
  /** モデル中心の z=0 平面での見える高さ */
  visibleHeight: number;
}

export function computeVrmFraming(input: VrmFramingInput): VrmFraming {
  const modelHeight = input.modelHeight > 0 ? input.modelHeight : 1;
  const scale = input.scale > 0 ? input.scale : 1;
  const heightRatio = input.heightRatio > 0 ? input.heightRatio : 0.92;
  const viewportWidth = input.viewportWidth > 0 ? input.viewportWidth : 1;
  const viewportHeight = input.viewportHeight > 0 ? input.viewportHeight : 1;

  const visibleHeight = modelHeight / (heightRatio * scale);
  const distance =
    visibleHeight / (2 * Math.tan((input.fovDeg * Math.PI) / 360));
  const visibleWidth = visibleHeight * (viewportWidth / viewportHeight);

  return {
    distance,
    modelX: (input.offsetX - 0.5) * visibleWidth,
    modelY: (0.5 - input.offsetY) * visibleHeight,
    visibleHeight,
  };
}
