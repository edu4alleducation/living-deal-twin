import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export type TwinDogScene = {
  rotate: (horizontal: number, vertical: number) => void;
  reset: () => void;
  dispose: () => void;
};

export type TwinDogTrackingMode = "local" | "page" | "screen";

type TwinDogSceneOptions = {
  host: HTMLElement;
  loading?: boolean;
  trackingArea?: HTMLElement;
  trackingMode?: TwinDogTrackingMode;
  onReady: () => void;
  onUnavailable: () => void;
};

type TexturedMaterial = THREE.Material & { map?: THREE.Texture | null };

const MODEL_URL = "/artwork/twin-dog/blue-earth-dog.glb";
const MODEL_PATH = "/artwork/twin-dog/";
const CAMERA_TARGET = new THREE.Vector3(0, 0.35, 0.55);
const REST_PITCH = 0.30;
const HOME_REST_PITCH = 0.18;
const FALLBACK_FIT_RADIUS = 1.515;
const MAX_HALO_OFFSET = 0.075;

const vertexShader = `
varying vec3 vNormal;
varying vec3 vView;
varying vec2 vUv;
void main(){
 vNormal=normalize(normalMatrix*normal);
 vec4 p=modelViewMatrix*vec4(position,1.0);
 vView=-p.xyz;
 vUv=uv;
 gl_Position=projectionMatrix*p;
}`;

const haloVertexShader = `
uniform float uOffset;
varying vec3 vNormal;
varying vec3 vView;
void main(){
 vNormal=normalize(normalMatrix*normal);
 vec4 p=modelViewMatrix*vec4(position+normal*uOffset,1.0);
 vView=-p.xyz;
 gl_Position=projectionMatrix*p;
}`;

const haloFragmentShader = `
uniform float uGlowStrength;
uniform float uOpacity;
varying vec3 vNormal;
varying vec3 vView;
void main(){
 vec3 N=normalize(vNormal),V=normalize(vView);
 float facing=abs(dot(N,V));
 float rim=pow(1.-facing,3.)*smoothstep(0.,.3,facing);
 float alpha=rim*uGlowStrength*uOpacity;
 gl_FragColor=vec4(vec3(.11,.46,1.),alpha);
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
}`;

const bubbleFragmentShader = `
uniform float uLayerFade;
uniform float uFeatureFade;
uniform float uEye;
uniform float uNose;
uniform float uGlowStrength;
varying vec3 vNormal;
varying vec3 vView;
void main(){
 vec3 N=normalize(vNormal),V=normalize(vView);
 float facing=abs(dot(N,V));
 float soft=pow(1.0-facing,1.0);
 float rim=pow(1.0-facing,5.0);
 vec3 light=normalize(vec3(-.7,1.,1.));
 float diffuse=max(dot(N,light),0.0);
 float highlight=pow(max(dot(N,normalize(V+light)),0.0),25.0);
 vec3 blue=vec3(.035,.31,.75);
 vec3 color=vec3(.006,.025,.065)+blue*(.10+soft*.9)+vec3(.19,.58,1.)*rim*1.05;
 color+=vec3(.27,.52,.82)*highlight*.6;
 float alpha=(.012+soft*.32)*mix(.4,1.,rim)+rim*.39+highlight*.16;
 if(uGlowStrength>0.){float edge=1.-facing;float core=pow(edge,2.8);float bloom=pow(edge,1.6);color=vec3(.001,.008,.018)+vec3(.05,.19,1.18)*(core*3.+bloom*.45)*uGlowStrength+vec3(.01,.11,.35)*highlight;alpha=.004+soft*.025+core*(.82*uGlowStrength+.12)+bloom*.065+highlight*.07;}
 if(uNose>.5){color=mix(color,vec3(.20,.46,.73)+diffuse*vec3(.25,.32,.38)+highlight*.65,clamp(uFeatureFade,0.,1.));alpha=mix(clamp(alpha*uLayerFade,0.,.9),1.,clamp(uFeatureFade,0.,1.));}
 if(uEye>.5){color=vec3(.20,.46,.73)+diffuse*vec3(.25,.32,.38)+highlight*.65;alpha=clamp(uFeatureFade,0.,1.);}
 gl_FragColor=vec4(color,(uEye>.5||uNose>.5)?alpha:clamp(alpha*uLayerFade*uFeatureFade,0.,.9));
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
}`;

const coastFragmentShader = `
uniform sampler2D uMap;
uniform sampler2D uGlowMap;
uniform float uLayerFade;
uniform float uGlowStrength;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main(){
 vec2 texel=vec2(1./2048.,1./1024.)*2.5;
 float mask=texture2D(uMap,vUv).a;
 mask=max(mask,texture2D(uMap,vUv+vec2(-texel.x,-texel.y)).a);
 mask=max(mask,texture2D(uMap,vUv+vec2(0.,-texel.y)).a);
 mask=max(mask,texture2D(uMap,vUv+vec2(texel.x,-texel.y)).a);
 mask=max(mask,texture2D(uMap,vUv+vec2(-texel.x,0.)).a);
 mask=max(mask,texture2D(uMap,vUv+vec2(texel.x,0.)).a);
 mask=max(mask,texture2D(uMap,vUv+vec2(-texel.x,texel.y)).a);
 mask=max(mask,texture2D(uMap,vUv+vec2(0.,texel.y)).a);
 mask=max(mask,texture2D(uMap,vUv+vec2(texel.x,texel.y)).a);
 float facing=abs(dot(normalize(vNormal),normalize(vView)));
 float alpha=smoothstep(.08,.55,mask)*uLayerFade*(.45+.55*smoothstep(0.,.35,facing));
 float halo=texture2D(uGlowMap,vUv).a;
 float haloAlpha=halo*uGlowStrength*1.8*uLayerFade*(.45+.55*smoothstep(0.,.35,facing));
 alpha=clamp(alpha+haloAlpha*(1.-alpha),0.,.98);
 if(alpha<.002)discard;
 gl_FragColor=vec4(vec3(.11,.45,.97),alpha);
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
}`;

function materialRole(material: THREE.Material, fallback: string) {
  return material.userData.role || material.name || fallback;
}

function textureFromUniform(value: unknown) {
  return value && typeof value === "object" && (value as THREE.Texture).isTexture
    ? (value as THREE.Texture)
    : null;
}

function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh;
}

function disposeTextures(textures: Iterable<THREE.Texture>) {
  const bitmaps = new Set<ImageBitmap>();
  for (const texture of textures) {
    const image: unknown = texture.source.data;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) bitmaps.add(image);
    texture.dispose();
  }
  bitmaps.forEach((bitmap) => bitmap.close());
}

function featureCenterForReferencedVertices(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute("position");
  if (!position) return new THREE.Vector3();

  const bounds = new THREE.Box3();
  const index = geometry.index;
  const point = new THREE.Vector3();
  if (index) {
    for (let offset = 0; offset < index.count; offset += 1) {
      const vertex = index.getX(offset);
      if (vertex < position.count) bounds.expandByPoint(point.fromBufferAttribute(position, vertex));
    }
  } else {
    for (let vertex = 0; vertex < position.count; vertex += 1) {
      bounds.expandByPoint(point.fromBufferAttribute(position, vertex));
    }
  }
  return bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3());
}

export function createTwinDogScene({ host, loading = false, trackingArea = host, trackingMode = "local", onReady, onUnavailable }: TwinDogSceneOptions): TwinDogScene {
  const onHomepage = trackingMode === "page";
  const onScreenTracking = trackingMode === "screen";
  const pointerArea = onHomepage || onScreenTracking ? document.documentElement : trackingArea;
  const restPitch = onHomepage ? HOME_REST_PITCH : REST_PITCH;
  const restDirection = new THREE.Vector3(0, Math.sin(restPitch), Math.cos(restPitch)).multiplyScalar(10);
  let renderer: THREE.WebGLRenderer | null = null;
  let scene: THREE.Scene | null = null;
  let camera: THREE.OrthographicCamera | null = null;
  let controls: OrbitControls | null = null;
  let model: THREE.Object3D | null = null;
  let pendingFrame: number | null = null;
  let pendingDelay: number | null = null;
  let lastLoadingDraw = 0;
  let lastSpinTime = 0;
  let renderCount = 0;
  let following = false;
  let dragging = false;
  let dragUsesHover = false;
  let pointerInside = false;
  let applyingTracking = false;
  let targetYaw = 0;
  let targetPitch = restPitch;
  let trackingTime = 0;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let documentVisible = document.visibilityState !== "hidden";
  let onScreen = true;
  let failed = false;
  let disposed = false;
  let modelReady = false;
  let readyNotified = false;
  const fitCenter = CAMERA_TARGET.clone();
  let fitRadius = FALLBACK_FIT_RADIUS;
  let resizeObserver: ResizeObserver | null = null;
  let intersectionObserver: IntersectionObserver | null = null;
  let coastGlowMap: THREE.Texture | null = null;

  const abort = new AbortController();
  const materialCache = new Map<string, THREE.ShaderMaterial>();
  const ownedMaterials = new Set<THREE.Material>();
  const ownedTextures = new Set<THREE.Texture>();
  const originalMaterials = new Set<THREE.Material>();
  const geometrySet = new Set<THREE.BufferGeometry>();

  const noOp: TwinDogScene = { rotate: () => undefined, reset: () => undefined, dispose: () => undefined };

  function canRender() {
    return !disposed && !failed && documentVisible && onScreen;
  }

  function pause() {
    if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
    if (pendingDelay !== null) window.clearTimeout(pendingDelay);
    pendingFrame = null;
    pendingDelay = null;
    lastSpinTime = 0;
    host.dataset.pendingFrame = "0";
  }

  function scheduleDraw() {
    if (!renderer || !model || !canRender() || pendingFrame !== null || pendingDelay !== null) return;
    const delay = loading ? 1000 / 24 - (performance.now() - lastLoadingDraw) : 0;
    if (delay > 1) {
      pendingDelay = window.setTimeout(() => { pendingDelay = null; scheduleDraw(); }, delay);
      return;
    }
    pendingFrame = window.requestAnimationFrame(draw);
    host.dataset.pendingFrame = "1";
  }

  function onControlsChange() {
    if (!applyingTracking) scheduleDraw();
  }

  function follow(yaw: number, pitch: number) {
    targetYaw = yaw;
    targetPitch = pitch;
    if (!following) trackingTime = 0;
    following = true;
    scheduleDraw();
  }

  function onPointerMove(event: PointerEvent) {
    if ((event.pointerType !== "mouse" && event.pointerType !== "pen") || event.buttons || dragging) return;
    if ((onHomepage || onScreenTracking) && (reducedMotion.matches || !window.matchMedia("(hover: hover) and (pointer: fine)").matches)) return;
    const bounds = onScreenTracking ? {
      left: 0,
      top: 0,
      width: document.documentElement.clientWidth || window.innerWidth,
      height: document.documentElement.clientHeight || window.innerHeight,
    } : host.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    pointerInside = true;
    // Aim from the dog's center, even when the cursor is over the partner below it.
    // Angular mapping keeps the motion responsive without hitting a shallow tilt cap.
    const x = event.clientX - (bounds.left + bounds.width / 2);
    const y = event.clientY - (bounds.top + bounds.height / 2);
    const tilt = Math.atan2(y, bounds.height * .65);
    const yaw = -Math.atan2(x, bounds.width * .7);
    // Looking down needs less camera travel to keep the protruding nose in view.
    const pitch = restPitch + tilt * (y > 0 ? .60 : 1);
    follow(onHomepage ? THREE.MathUtils.clamp(yaw, -.8, .8) : yaw,
      onHomepage ? THREE.MathUtils.clamp(pitch, -.55, .55) : pitch);
  }

  function onPointerLeave(event: PointerEvent) {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    pointerInside = false;
    if (!dragging) follow(0, restPitch);
  }

  function onPointerDown(event: PointerEvent) {
    dragUsesHover = event.pointerType === "mouse" || event.pointerType === "pen";
  }

  function onDragStart() {
    dragging = true;
    following = false;
  }

  function onDragEnd() {
    dragging = false;
    if (dragUsesHover && !pointerInside) follow(0, restPitch);
  }

  function updateTracking() {
    if (!following || dragging || !camera || !controls) return false;
    const now = performance.now();
    const delta = trackingTime ? Math.min(now - trackingTime, 50) : 16;
    trackingTime = now;
    const alpha = reducedMotion.matches ? 1 : 1 - Math.exp(-delta / 18);
    const yaw = controls.getAzimuthalAngle();
    const pitch = Math.PI / 2 - controls.getPolarAngle();
    const nextYaw = Math.abs(targetYaw - yaw) < .001 ? targetYaw : yaw + (targetYaw - yaw) * alpha;
    const nextPitch = Math.abs(targetPitch - pitch) < .001 ? targetPitch : pitch + (targetPitch - pitch) * alpha;
    const distance = camera.position.distanceTo(controls.target);
    applyingTracking = true;
    camera.position.setFromSphericalCoords(distance, Math.PI / 2 - nextPitch, nextYaw).add(controls.target);
    controls.update();
    applyingTracking = false;
    return nextYaw !== targetYaw || nextPitch !== targetPitch;
  }

  function collectTextureResources(material: THREE.Material, target = ownedTextures) {
    const textured = material as TexturedMaterial;
    if (textured.map) target.add(textured.map);
    const uniforms = (material as THREE.ShaderMaterial).uniforms;
    for (const key of ["uMap", "uGlowMap"]) {
      const texture = textureFromUniform(uniforms?.[key]?.value);
      if (texture) target.add(texture);
    }
    for (const value of Object.values(material as unknown as Record<string, unknown>)) {
      if (value && typeof value === "object" && (value as THREE.Texture).isTexture) {
        target.add(value as THREE.Texture);
      }
    }
  }

  function collectMaterialResources(material: THREE.Material) {
    ownedMaterials.add(material);
    collectTextureResources(material);
  }

  function collectObjectResources(root: THREE.Object3D) {
    root.traverse((object) => {
      if (!isMesh(object)) return;
      geometrySet.add(object.geometry);
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => {
        if (material) {
          originalMaterials.add(material);
          collectTextureResources(material);
        }
      });
    });
  }

  function disposeModelResources(root: THREE.Object3D | null) {
    if (!root) return;
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    root.traverse((object) => {
      if (!isMesh(object)) return;
      geometries.add(object.geometry);
      const entries = Array.isArray(object.material) ? object.material : [object.material];
      entries.forEach((material) => {
        if (!material) return;
        materials.add(material);
        const textured = material as TexturedMaterial;
        if (textured.map) textures.add(textured.map);
        const uniforms = (material as THREE.ShaderMaterial).uniforms;
        for (const key of ["uMap", "uGlowMap"]) {
          const texture = textureFromUniform(uniforms?.[key]?.value);
          if (texture) textures.add(texture);
        }
        for (const value of Object.values(material as unknown as Record<string, unknown>)) {
          if (value && typeof value === "object" && (value as THREE.Texture).isTexture) {
            textures.add(value as THREE.Texture);
          }
        }
      });
    });
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
    disposeTextures(textures);
  }

  function disposeResources() {
    if (model && scene) scene.remove(model);
    model = null;

    geometrySet.forEach((geometry) => geometry.dispose());
    ownedMaterials.forEach((material) => material.dispose());
    originalMaterials.forEach((material) => material.dispose());
    disposeTextures(ownedTextures);
    geometrySet.clear();
    ownedMaterials.clear();
    originalMaterials.clear();
    ownedTextures.clear();
    materialCache.clear();
    coastGlowMap = null;
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    abort.abort();
    pause();
    resizeObserver?.disconnect();
    intersectionObserver?.disconnect();
    resizeObserver = null;
    intersectionObserver = null;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    reducedMotion.removeEventListener("change", onMotionPreferenceChange);
    if (renderer) renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
    pointerArea.removeEventListener("pointerdown", onPointerDown, true);
    pointerArea.removeEventListener("pointerenter", onPointerMove);
    pointerArea.removeEventListener("pointermove", onPointerMove, true);
    pointerArea.removeEventListener("pointerleave", onPointerLeave);
    controls?.removeEventListener("start", onDragStart);
    controls?.removeEventListener("end", onDragEnd);
    controls?.removeEventListener("change", onControlsChange);
    controls?.dispose();
    controls = null;
    disposeResources();
    renderer?.dispose();
    renderer?.forceContextLoss();
    renderer?.domElement.remove();
    renderer = null;
    scene = null;
    camera = null;
  }

  function fail() {
    if (disposed || failed) return;
    failed = true;
    pause();
    abort.abort();
    onUnavailable();
    cleanup();
  }

  function onContextLost(event: Event) {
    event.preventDefault();
    fail();
  }

  function onVisibilityChange() {
    documentVisible = document.visibilityState !== "hidden";
    if (documentVisible) scheduleDraw();
    else pause();
  }

  function onMotionPreferenceChange() {
    lastSpinTime = 0;
    if (loading) scheduleDraw();
  }

  function fitCameraToModel(root: THREE.Object3D) {
    root.updateMatrixWorld(true);
    const bounds = new THREE.Box3();
    const point = new THREE.Vector3();
    const visitVertices = (visit: (vertex: THREE.Vector3) => void) => {
      root.traverse((object) => {
        if (!isMesh(object)) return;
        const position = object.geometry.getAttribute("position");
        if (!position) return;
        const index = object.geometry.index;
        if (index) {
          for (let offset = 0; offset < index.count; offset += 1) {
            const vertex = index.getX(offset);
            if (vertex < position.count) visit(point.fromBufferAttribute(position, vertex).applyMatrix4(object.matrixWorld));
          }
        } else {
          for (let vertex = 0; vertex < position.count; vertex += 1) {
            visit(point.fromBufferAttribute(position, vertex).applyMatrix4(object.matrixWorld));
          }
        }
      });
    };
    visitVertices((vertex) => bounds.expandByPoint(vertex));
    if (bounds.isEmpty()) return;
    fitCenter.copy(bounds.getCenter(new THREE.Vector3()));
    let radius = 0;
    visitVertices((vertex) => { radius = Math.max(radius, vertex.distanceTo(fitCenter)); });
    fitRadius = (radius + MAX_HALO_OFFSET) * 1.15;
    if (!camera || !controls) return;
    controls.target.copy(fitCenter);
    camera.position.copy(fitCenter).add(restDirection);
    camera.updateProjectionMatrix();
    controls.update();
    controls.saveState();
  }

  function resize() {
    if (!renderer || !camera) return;
    const width = Math.max(host.clientWidth, 1);
    const height = Math.max(host.clientHeight, 1);
    renderer.setSize(width, height, false);
    const aspect = width / height;
    const halfHeight = fitRadius * Math.max(1, 1 / aspect);
    const halfWidth = halfHeight * aspect;
    camera.left = -halfWidth;
    camera.right = halfWidth;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
    scheduleDraw();
  }

  function skin(old: THREE.Material, role: string) {
    const cached = materialCache.get(role);
    if (cached) return cached;

    const coast = role.startsWith("coast");
    const back = role.endsWith("back");
    const coastOpacity = back ? (onHomepage ? 0.09 : 0.15) : (onHomepage ? 1.2 : 1);
    const map = (old as TexturedMaterial).map ?? null;
    if (coast && !coastGlowMap && map?.image) {
      const canvas = document.createElement("canvas");
      canvas.width = 2048;
      canvas.height = 1024;
      const context = canvas.getContext("2d");
      if (context) {
        context.filter = "blur(7px)";
        context.drawImage(map.image as CanvasImageSource, 0, 0, canvas.width, canvas.height);
        coastGlowMap = new THREE.CanvasTexture(canvas);
        coastGlowMap.flipY = map.flipY;
        coastGlowMap.wrapS = map.wrapS;
        coastGlowMap.wrapT = map.wrapT;
      }
    }

    const material = new THREE.ShaderMaterial({
      name: role,
      uniforms: {
        uLayerFade: { value: coast ? coastOpacity : (back ? 0.12 : 1) },
        uFeatureFade: { value: 1 },
        uEye: { value: role === "eye" ? 1 : 0 },
        uNose: { value: role.startsWith("nose") ? 1 : 0 },
        uMap: { value: map },
        uGlowMap: { value: coast ? coastGlowMap : null },
        uGlowStrength: { value: coast && onHomepage ? 1 : (role.startsWith("bubble") || coast ? 0.75 : 0) },
      },
      vertexShader,
      fragmentShader: coast ? coastFragmentShader : bubbleFragmentShader,
      transparent: true,
      depthWrite: role === "eye" || role.startsWith("nose"),
      depthTest: true,
      side: THREE.FrontSide,
      toneMapped: !(coast || role.startsWith("bubble")),
    });
    material.userData.role = role;
    materialCache.set(role, material);
    collectMaterialResources(material);
    if (map) ownedTextures.add(map);
    if (coastGlowMap) ownedTextures.add(coastGlowMap);
    return material;
  }

  function prepareModel(nextModel: THREE.Object3D) {
    const haloCandidates: THREE.Mesh[] = [];
    nextModel.traverse((object) => {
      if (!isMesh(object)) return;
      object.geometry.computeBoundingSphere();
      const entries = Array.isArray(object.material) ? object.material : [object.material];
      const original = entries[0];
      if (!original) return;
      originalMaterials.add(original);
      const role = materialRole(original, object.name);
      object.material = skin(original, role);
      const material = object.material as THREE.ShaderMaterial;
      if (role === "bubble-front") haloCandidates.push(object);
      if (role === "eye") {
        const eyeMaterial = material.clone();
        eyeMaterial.name = role;
        eyeMaterial.userData.role = role;
        collectMaterialResources(eyeMaterial);
        object.material = eyeMaterial;
        object.userData.featureCenter = object.geometry.boundingSphere?.center.clone() ?? new THREE.Vector3();
      }
      if (role.startsWith("nose")) {
        object.userData.featureCenter = featureCenterForReferencedVertices(object.geometry);
      }
      // Compact meshes have different depth-sort centers; paint features last
      // so transparent glass cannot draw over only some of their triangles.
      object.renderOrder = role.startsWith("nose") ? 4 : role === "eye" ? 5
        : role.endsWith("back") ? (role.startsWith("coast") ? 1 : 0)
        : role.startsWith("coast") ? 3 : 2;
    });

    haloCandidates.forEach((parent) => {
      [[0.022, 1], [0.075, 0.65]].forEach(([offset, opacity]) => {
        const haloMaterial = new THREE.ShaderMaterial({
          uniforms: {
            uGlowStrength: { value: 0.75 },
            uOpacity: { value: opacity },
            uOffset: { value: offset },
            uMap: { value: null },
          },
          vertexShader: haloVertexShader,
          fragmentShader: haloFragmentShader,
          transparent: true,
          depthWrite: false,
          depthTest: true,
          side: THREE.BackSide,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
        });
        haloMaterial.name = "bubble-halo";
        collectMaterialResources(haloMaterial);
        const halo = new THREE.Mesh(parent.geometry, haloMaterial);
        halo.renderOrder = -1;
        parent.add(halo);
      });
    });

  }

  function draw() {
    pendingFrame = null;
    host.dataset.pendingFrame = "0";
    if (!renderer || !camera || !scene || !model || !canRender()) return;

    const now = performance.now();
    lastLoadingDraw = now;
    const spinning = loading && !reducedMotion.matches;
    if (loading && controls) {
      controls.autoRotate = spinning;
      applyingTracking = true;
      controls.update(lastSpinTime ? Math.min((now - lastSpinTime) / 1000, .1) : 0);
      applyingTracking = false;
      lastSpinTime = now;
    }
    const trackingMoving = loading ? false : updateTracking();
    const toward = camera.position.clone().sub(new THREE.Vector3(0, 0.1, 0.3)).normalize();
    model.traverse((object) => {
      if (!isMesh(object) || !object.userData.featureCenter) return;
      const center = object.userData.featureCenter.clone().applyMatrix4(object.matrixWorld);
      const facing = center.sub(new THREE.Vector3(0, 0.1, 0.3)).normalize().dot(toward);
      const material = object.material as THREE.ShaderMaterial;
      const role = material.name;
      const fade = role.startsWith("nose")
        ? THREE.MathUtils.smoothstep(facing, -0.9, -0.55)
        : THREE.MathUtils.smoothstep(facing, -0.28, 0.12);
      if (material.uniforms?.uFeatureFade) material.uniforms.uFeatureFade.value = fade;
      material.depthWrite = fade >= 0.999;
    });

    try {
      renderer.render(scene, camera);
    } catch {
      fail();
      return;
    }

    host.dataset.yaw = String(controls?.getAzimuthalAngle() ?? 0);
    host.dataset.pitch = String(Math.PI / 2 - (controls?.getPolarAngle() ?? Math.PI / 2));
    if (trackingMoving || spinning) scheduleDraw();
    renderCount += 1;
    host.dataset.renderCount = String(renderCount);
    if (modelReady && !readyNotified) {
      readyNotified = true;
      onReady();
    }
  }

  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  } catch {
    onUnavailable();
    return noOp;
  }

  renderer.setPixelRatio(loading ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.domElement.dataset.twinDogCanvas = "true";
  renderer.domElement.setAttribute("aria-hidden", "true");
  host.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  camera.position.copy(CAMERA_TARGET).add(restDirection);
  controls = new OrbitControls(camera, renderer.domElement);
  renderer.domElement.style.touchAction = "pan-y pinch-zoom";
  controls.target.copy(CAMERA_TARGET);
  controls.enableDamping = false;
  controls.autoRotate = false;
  if (loading) controls.autoRotateSpeed = 8;
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.enableRotate = !loading && trackingMode !== "page";
  controls.addEventListener("change", onControlsChange);
  controls.addEventListener("start", onDragStart);
  controls.addEventListener("end", onDragEnd);
  if (!loading) {
    pointerArea.addEventListener("pointerdown", onPointerDown, { passive: true, capture: true });
    pointerArea.addEventListener("pointerenter", onPointerMove, { passive: true });
    pointerArea.addEventListener("pointermove", onPointerMove, { passive: true, capture: true });
    pointerArea.addEventListener("pointerleave", onPointerLeave, { passive: true });
  }
  controls.update();

  renderer.domElement.addEventListener("webglcontextlost", onContextLost, { passive: false });
  document.addEventListener("visibilitychange", onVisibilityChange);
  if (loading) reducedMotion.addEventListener("change", onMotionPreferenceChange);
  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);
  if ("IntersectionObserver" in window) {
    intersectionObserver = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      if (onScreen) scheduleDraw();
      else pause();
    });
    intersectionObserver.observe(host);
  }
  resize();

  void (async () => {
    try {
      const response = await fetch(loading ? MODEL_PATH + "blue-earth-dog-loading.glb" : MODEL_URL, { signal: abort.signal });
      if (!response.ok) throw new Error(`Model request failed (${response.status})`);
      const data = await response.arrayBuffer();
      const parsed = await new GLTFLoader().parseAsync(data, MODEL_PATH);
      if (disposed || failed) {
        disposeModelResources(parsed.scene);
        return;
      }
      model = parsed.scene;
      collectObjectResources(model);
      prepareModel(model);
      scene?.add(model);
      scene?.updateMatrixWorld(true);
      fitCameraToModel(model);
      resize();
      modelReady = true;
      scheduleDraw();
    } catch (error) {
      if (!disposed && !failed && !(error instanceof DOMException && error.name === "AbortError")) fail();
    }
  })();

  return {
    rotate: (horizontal, vertical) => {
      if (disposed || failed || !controls) return;
      following = false;
      controls.rotateLeft(horizontal);
      controls.rotateUp(vertical);
    },
    reset: () => {
      if (disposed || failed || !controls) return;
      following = false;
      controls.reset();
      scheduleDraw();
    },
    dispose: cleanup,
  };
}
