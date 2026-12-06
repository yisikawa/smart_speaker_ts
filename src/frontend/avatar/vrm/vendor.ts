import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";

/**
 * VRM レンダラ用のベンダーバンドル。
 * `live2d.js` と同じく、VRM を選んだときだけ遅延ロードされる。
 */
(window as unknown as { SumikaVrm?: unknown }).SumikaVrm = {
  THREE,
  GLTFLoader,
  VRMLoaderPlugin,
  VRMUtils,
};
