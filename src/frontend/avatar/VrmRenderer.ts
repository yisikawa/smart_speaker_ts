import type * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { VRMAnimation } from "@pixiv/three-vrm-animation";
import type { EmotionKey } from "../../shared/avatar/emotion";
import type { AvatarConfigPayload } from "../../shared/protocol";
import { computeVrmFraming } from "../../shared/avatar/vrmFraming";
import { resolveVrmExpression } from "../../shared/avatar/vrmMapping";
import { sampleVrmBlink } from "../../shared/avatar/vrmMotion";
import {
  VRM_MOTION_NAMES,
  vrmClipForEmotion,
  vrmMotionUrl,
  type VrmMotionName,
} from "../../shared/avatar/vrmClips";
import type { AvatarRenderer } from "./types";

interface GltfLoaderLike {
  register(callback: (parser: unknown) => unknown): void;
  loadAsync(url: string): Promise<{
    userData: { vrm?: VRM; vrmAnimations?: VRMAnimation[] };
  }>;
}

interface VrmVendor {
  THREE: typeof import("three");
  GLTFLoader: new () => GltfLoaderLike;
  VRMLoaderPlugin: new (parser: unknown) => unknown;
  VRMAnimationLoaderPlugin: new (parser: unknown) => unknown;
  createVRMAnimationClip(animation: VRMAnimation, vrm: VRM): THREE.AnimationClip;
  VRMUtils: {
    rotateVRM0(vrm: VRM): void;
    removeUnnecessaryVertices(object: THREE.Object3D): void;
    combineSkeletons(object: THREE.Object3D): void;
    deepDispose(object: THREE.Object3D): void;
  };
}

interface VrmWindow {
  SumikaVrm?: VrmVendor | { error: string };
}

const VENDOR_URL = "vrm.js";
const VENDOR_TIMEOUT_MS = 15000;
const FOV_DEG = 30;
const MODEL_HEIGHT_RATIO = 0.92;
const BLINK_DURATION_MS = 120;
const IDLE_CLIP_NAME = "idle" as const;
const GESTURE_FADE_SECONDS = 0.15;
const IDLE_FADE_SECONDS = 0.25;

function currentVendor(): VrmVendor | { error: string } | undefined {
  return (window as unknown as VrmWindow).SumikaVrm;
}

function isVendor(value: VrmVendor | { error: string }): value is VrmVendor {
  return typeof (value as VrmVendor).GLTFLoader === "function";
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL(src, document.baseURI).toString();
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`VRM ランタイムを読み込めません: ${script.src}`));
    document.head.append(script);
  });
}

async function ensureVendor(): Promise<VrmVendor> {
  const existing = currentVendor();
  if (existing) {
    if (isVendor(existing)) {
      return existing;
    }
    throw new Error(existing.error);
  }

  await loadScript(VENDOR_URL);

  const deadline = Date.now() + VENDOR_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const vendor = currentVendor();
    if (vendor) {
      if (isVendor(vendor)) {
        return vendor;
      }
      throw new Error(vendor.error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("VRM ランタイムの初期化がタイムアウトしました");
}

/** VRM（three-vrm）の描画。VRMA の idle / 感情モーション・口パク・表情・spring bone を担う */
export class VrmRenderer implements AvatarRenderer {
  readonly name = "vrm" as const;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private root: THREE.Group | null = null;
  private vrm: VRM | null = null;
  private three: VrmVendor["THREE"] | null = null;
  private vendorUtils: VrmVendor["VRMUtils"] | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private idleAction: THREE.AnimationAction | null = null;
  private gestureAction: THREE.AnimationAction | null = null;
  private readonly clips = new Map<VrmMotionName, THREE.AnimationClip>();
  private container: HTMLElement | null = null;
  private config: AvatarConfigPayload | null = null;
  private loading: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private raf = 0;
  private lastFrame = 0;
  private baseHeight = 0;
  private mouthLevel = 0;
  private expressionName: string | null = null;
  private nextBlinkAt = 0;
  private blinkStart: number | null = null;
  private readonly handleResize = (): void => this.layout();
  private readonly handleGestureFinished = (event: {
    action?: THREE.AnimationAction;
  }): void => {
    if (!event.action || event.action !== this.gestureAction) {
      return;
    }
    // clampWhenFinished のまま放置すると、終了したアクションが weight 1 で残り
    // idle と混ざり続ける。idle を戻すのと同時にフェードアウトさせる。
    event.action.fadeOut(IDLE_FADE_SECONDS);
    this.gestureAction = null;
    this.idleAction?.reset().fadeIn(IDLE_FADE_SECONDS).play();
  };

  async mount(container: HTMLElement, config: AvatarConfigPayload): Promise<void> {
    this.destroy();
    this.container = container;
    this.config = config;
    if (!config.modelUrl) {
      throw new Error("VRM の modelUrl が空です");
    }

    const loading = document.createElement("div");
    loading.className = "avatar-vrm-loading";
    loading.textContent = "VRM を読み込み中…";
    container.append(loading);
    this.loading = loading;

    try {
      const vendor = await ensureVendor();
      this.vendorUtils = vendor.VRMUtils;
      this.three = vendor.THREE;
      const THREE = vendor.THREE;

      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.className = "avatar-vrm-canvas";
      container.append(renderer.domElement);
      this.renderer = renderer;

      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 0.8));
      const light = new THREE.DirectionalLight(0xffffff, 1.0);
      light.position.set(1, 2, 3);
      scene.add(light);
      this.scene = scene;

      const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.1, 100);
      this.camera = camera;

      const loader = new vendor.GLTFLoader();
      loader.register((parser) => new vendor.VRMLoaderPlugin(parser));
      const gltf = await loader.loadAsync(config.modelUrl);
      const vrm = gltf.userData.vrm;
      if (!vrm) {
        throw new Error("VRM データが見つかりません");
      }

      if (vrm.meta.metaVersion === "0") {
        vendor.VRMUtils.rotateVRM0(vrm);
      }
      vendor.VRMUtils.removeUnnecessaryVertices(vrm.scene);
      vendor.VRMUtils.combineSkeletons(vrm.scene);

      const box = new THREE.Box3().setFromObject(vrm.scene);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      if (!(size.y > 0)) {
        throw new Error("VRM の高さを取得できません");
      }
      vrm.scene.position.sub(center);

      const root = new THREE.Group();
      root.add(vrm.scene);
      scene.add(root);
      this.root = root;
      this.vrm = vrm;
      this.baseHeight = size.y;

      await this.loadMotionClips(vendor, vrm, config.modelUrl);
      const idleClip = this.clips.get(IDLE_CLIP_NAME);
      if (!idleClip) {
        throw new Error("VRM の idle モーションが見つかりません");
      }
      const mixer = new THREE.AnimationMixer(vrm.scene);
      this.mixer = mixer;
      this.idleAction = mixer.clipAction(idleClip);
      this.idleAction.setLoop(THREE.LoopRepeat, Infinity);
      this.idleAction.play();
      mixer.addEventListener("finished", this.handleGestureFinished);

      this.layout();
      const now = performance.now();
      this.lastFrame = now;
      this.nextBlinkAt = now + 2500 + Math.random() * 3500;
      this.blinkStart = null;
      this.expressionName = null;
      this.mouthLevel = 0;

      window.addEventListener("resize", this.handleResize);
      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(() => this.layout());
        this.resizeObserver.observe(container);
      }

      this.loading?.remove?.();
      this.loading = null;
      renderer.domElement.dataset.vrm = "ready";
      this.raf = requestAnimationFrame(this.loop);
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  setMouth(level: number): void {
    this.mouthLevel = Math.min(1, Math.max(0, level));
  }

  setExpression(name: string | null, emotion?: EmotionKey | null): void {
    const manager = this.vrm?.expressionManager;
    if (!manager) {
      this.expressionName = null;
      return;
    }
    const available = new Set(Object.keys(manager.expressionMap));
    const next = resolveVrmExpression(name, emotion, available);
    if (this.expressionName && this.expressionName !== next) {
      manager.setValue(this.expressionName, 0);
    }
    this.expressionName = next;
    if (next) {
      manager.setValue(next, 1);
    }
  }

  playMotion(_group: string | null, emotion?: EmotionKey | null): void {
    const name = vrmClipForEmotion(emotion);
    if (name) {
      this.startGesture(name);
    }
  }

  playMotionClip(name: string): void {
    if (name === IDLE_CLIP_NAME || !VRM_MOTION_NAMES.includes(name as VrmMotionName)) {
      return;
    }
    this.startGesture(name as VrmMotionName);
  }

  private startGesture(name: VrmMotionName): void {
    const clip = this.clips.get(name);
    const mixer = this.mixer;
    const three = this.three;
    if (!clip || !mixer || !three) {
      return;
    }
    if (this.gestureAction?.getClip() === clip && this.gestureAction.isRunning()) {
      return;
    }
    const action = mixer.clipAction(clip);
    action.reset();
    action.setLoop(three.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.enabled = true;
    action.setEffectiveTimeScale(1);
    action.setEffectiveWeight(1);
    this.idleAction?.fadeOut(GESTURE_FADE_SECONDS);
    if (this.gestureAction && this.gestureAction !== action) {
      this.gestureAction.fadeOut(GESTURE_FADE_SECONDS);
    }
    action.fadeIn(GESTURE_FADE_SECONDS).play();
    this.gestureAction = action;
  }

  destroy(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    window.removeEventListener("resize", this.handleResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.loading?.remove?.();
    this.loading = null;

    this.mixer?.removeEventListener("finished", this.handleGestureFinished);
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.idleAction = null;
    this.gestureAction = null;
    this.clips.clear();

    if (this.vrm) {
      try {
        this.vendorUtils?.deepDispose(this.vrm.scene);
      } catch {
        // 破棄時の失敗は無視する
      }
    }
    this.vrm = null;
    this.root = null;
    this.scene = null;
    this.camera = null;
    try {
      this.renderer?.dispose();
    } catch {
      // 同上
    }
    this.renderer?.domElement.remove?.();
    this.renderer = null;
    this.vendorUtils = null;
    this.three = null;
    this.container = null;
    this.config = null;
    this.baseHeight = 0;
    this.mouthLevel = 0;
    this.expressionName = null;
    this.blinkStart = null;
    this.nextBlinkAt = 0;
  }

  private async loadMotionClips(
    vendor: VrmVendor,
    vrm: VRM,
    modelUrl: string
  ): Promise<void> {
    const loader = new vendor.GLTFLoader();
    loader.register((parser) => new vendor.VRMAnimationLoaderPlugin(parser));
    for (const name of VRM_MOTION_NAMES) {
      try {
        const gltf = await loader.loadAsync(vrmMotionUrl(modelUrl, name));
        const animation = gltf.userData.vrmAnimations?.[0];
        if (!animation) {
          if (name === IDLE_CLIP_NAME) {
            throw new Error("idle VRMA が見つかりません");
          }
          continue;
        }
        this.clips.set(name, vendor.createVRMAnimationClip(animation, vrm));
      } catch (error) {
        if (name === IDLE_CLIP_NAME) {
          throw error;
        }
        console.warn(`[Avatar] VRM モーション ${name} を読み込めません`, error);
      }
    }
  }

  private readonly loop = (): void => {
    if (!this.renderer || !this.scene || !this.camera || !this.vrm) {
      return;
    }
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const delta = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    this.mixer?.update(delta);
    this.updatePose(now, delta);
    this.renderer.render(this.scene, this.camera);
  };

  private updatePose(now: number, delta: number): void {
    const vrm = this.vrm;
    if (!vrm) {
      return;
    }

    if (this.blinkStart === null && now >= this.nextBlinkAt) {
      this.blinkStart = now;
      this.nextBlinkAt = now + 2500 + Math.random() * 3500;
    }
    const blinkElapsed = this.blinkStart === null ? null : now - this.blinkStart;
    const blink = blinkElapsed === null ? 0 : sampleVrmBlink(blinkElapsed, BLINK_DURATION_MS);
    if (blinkElapsed !== null && blinkElapsed >= BLINK_DURATION_MS) {
      this.blinkStart = null;
    }

    const manager = vrm.expressionManager;
    if (manager) {
      if (manager.getExpression("aa")) {
        manager.setValue("aa", this.mouthLevel);
      }
      if (this.expressionName) {
        manager.setValue(this.expressionName, 1);
      }
      if (manager.getExpression("blink")) {
        manager.setValue("blink", blink);
      }
    }
    vrm.update(delta);
  }

  private layout(): void {
    if (!this.renderer || !this.camera || !this.root || !this.container || !this.config) {
      return;
    }
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    const framing = computeVrmFraming({
      modelHeight: this.baseHeight,
      viewportWidth: width,
      viewportHeight: height,
      fovDeg: FOV_DEG,
      heightRatio: MODEL_HEIGHT_RATIO,
      scale: this.config.scale,
      offsetX: this.config.offsetX,
      offsetY: this.config.offsetY,
    });
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.near = Math.max(0.01, framing.distance / 100);
    this.camera.far = Math.max(100, framing.distance * 10);
    this.camera.position.set(0, 0, framing.distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.root.position.set(framing.modelX, framing.modelY, 0);
  }
}
