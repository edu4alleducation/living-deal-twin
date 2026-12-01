"use client";

import { useEffect, useId, useRef, useState } from "react";
import { geoCentroid, geoContains, geoEquirectangular, geoGraticule10, geoPath } from "d3-geo";
import { feature, mesh } from "topojson-client";
import type { Feature, Geometry } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import * as THREE from "three";

import { Icon } from "@/components/ui";
import { markets, type Market } from "./markets";
import styles from "./workspace.module.css";

type Country = Feature<Geometry, { name: string }>;
type Atlas = Topology<{ countries: GeometryCollection<{ name: string }> }>;
type Command = "in" | "out" | "reset";
type GlobeController = {
  focus: (market?: Market) => void;
  command: (command: Command) => void;
  refresh: () => void;
  setVisible: (visible: boolean) => void;
};
type RelationshipMarker = { market: Market; activeDeals: number };
const pointMarkets = new Set(["SG", "HK", "MO", "LI", "MC", "SM", "VA", "AD", "LU", "MT"]);

const vertex = `
varying vec2 mapUV;
varying vec3 worldNormal;
void main() {
  mapUV = uv;
  worldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const fragment = `
uniform sampler2D earth;
uniform sampler2D borders;
uniform sampler2D selection;
varying vec2 mapUV;
varying vec3 worldNormal;
void main() {
  vec3 n = normalize(worldNormal);
  vec3 base = texture2D(earth, mapUV).rgb;
  vec4 line = texture2D(borders, mapUV);
  vec4 selected = texture2D(selection, mapUV);
  float light = smoothstep(-0.28, .85, dot(n, normalize(vec3(-.57,.45,.77))));
  float rim = pow(1.0 - max(n.z, 0.0), 3.2);
  float neutral = dot(base, vec3(.2126,.7152,.0722));
  vec3 color = mix(base, vec3(neutral), .03) * vec3(.94,.98,1.01);
  color = color * (.50 + .72 * light) + vec3(.009,.026,.042);
  float water = smoothstep(.012,.073,base.b-base.r) * (1.0-smoothstep(.18,.52,neutral));
  color = mix(color, color * vec3(.60,1.05,1.42) + vec3(0.0,.012,.045), water * .68);
  color = mix(color, vec3(.35,.55,.78), line.a * (.10 + .13 * light));
  color = mix(color, vec3(.025,.40,1.0), selected.a * .85);
  float highlight = pow(max(0.0, dot(n, normalize(vec3(-.36,.41,.86)))), 12.0);
  color += vec3(.055,.25,.92) * rim * (.55 + .42 * light) + vec3(.08,.12,.15) * highlight;
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}`;
const atmosphere = `
varying vec3 worldNormal;
void main() {
  vec3 n = normalize(worldNormal);
  float radius = length(n.xy);
  float distanceToRim = abs(radius - .93);
  float rim = exp(-pow(distanceToRim / .018, 2.0));
  float haze = exp(-pow(distanceToRim / .048, 2.0));
  float falloff = 1.0 - smoothstep(.976, 1.0, radius);
  float light = .65 + .35 * smoothstep(-.8,.8, dot(n, vec3(-.7,.55,.3)));
  vec3 blue = mix(vec3(.05,.22,.96), vec3(.32,.58,1.), rim);
  gl_FragColor = vec4(blue, (rim * .45 + haze * .25) * falloff * light);
}`;

function vector([lon, lat]: readonly [number, number]) {
  const phi = THREE.MathUtils.degToRad(lat);
  const theta = THREE.MathUtils.degToRad(lon);
  return new THREE.Vector3(Math.sin(theta) * Math.cos(phi), Math.sin(phi), Math.cos(theta) * Math.cos(phi));
}

function makeLayer() {
  const canvas = document.createElement("canvas");
  canvas.width = 4096;
  canvas.height = 2048;
  const context = canvas.getContext("2d")!;
  const projection = geoEquirectangular().scale(canvas.width / (2 * Math.PI)).translate([2048, 1024]).precision(.4);
  const texture = new THREE.CanvasTexture(canvas);
  const path = geoPath(projection, context);
  return { context, path, texture, projection };
}

function findMarket(country: Country) {
  if (country.id != null && country.id !== "-99") {
    return markets.find(({ numeric }) => numeric === String(country.id).padStart(3, "0"));
  }
  return markets.find(({ english }) => english === country.properties.name);
}

export function ComplianceGlobe({ selected, onSelect, relationships = [], visible = true }: { selected?: Market; onSelect: (market: Market) => void; relationships?: RelationshipMarker[]; visible?: boolean }) {
  const pinGradientId = useId();
  const surface = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const markerNodes = useRef(new Map<string, HTMLButtonElement>());
  const relationshipData = useRef(relationships);
  const controller = useRef<GlobeController | null>(null);
  const current = useRef(selected);
  const select = useRef(onSelect);
  const visibleRef = useRef(visible);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");

  useEffect(() => { select.current = onSelect; }, [onSelect]);
  useEffect(() => { relationshipData.current = relationships; controller.current?.refresh(); }, [relationships]);
  useEffect(() => {
    current.current = selected;
    controller.current?.focus(selected);
  }, [selected]);
  useEffect(() => {
    visibleRef.current = visible;
    controller.current?.setVisible(visible);
  }, [visible]);

  useEffect(() => {
    const host = surface.current;
    const label = pin.current;
    if (!host || !label) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
    } catch {
      const timer = window.requestAnimationFrame(() => setState("unavailable"));
      return () => window.cancelAnimationFrame(timer);
    }

    const abort = new AbortController();
    const canvas = renderer.domElement;
    canvas.setAttribute("aria-label", "交互式 3D 地球");
    canvas.setAttribute("role", "img");
    host.appendChild(canvas);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 20);
    camera.position.z = 5;
    const geometry = new THREE.SphereGeometry(1, 96, 64).rotateY(-Math.PI / 2);
    const border = makeLayer();
    const highlight = makeLayer();
    let earthReady = false;
    let geographyReady = false;
    let revealed = false;
    let failed = false;
    let revealFrame = 0;
    const loader = new THREE.TextureLoader();
    const earth = loader.load("/compliance/blue-marble.jpg", () => {
      if (!abort.signal.aborted) {
        earthReady = true;
        requestRender();
      }
    }, undefined, unavailable);
    earth.colorSpace = THREE.SRGBColorSpace;
    earth.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const material = new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: fragment,
      uniforms: { earth: { value: earth }, borders: { value: border.texture }, selection: { value: highlight.texture } },
    });
    const globe = new THREE.Mesh(geometry, material);
    scene.add(globe);
    const glowMaterial = new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: atmosphere,
      transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
    });
    const glow = new THREE.Mesh(geometry, glowMaterial);
    glow.scale.setScalar(1.075);
    glow.renderOrder = 1;
    scene.add(glow);

    const ray = new THREE.Raycaster();
    const xAxis = new THREE.Vector3(1, 0, 0);
    const yAxis = new THREE.Vector3(0, 1, 0);
    const pitch = new THREE.Quaternion();
    const cameraFacing = new THREE.Vector3();
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const byCode = new Map<string, Country>();
    const centers = new Map<string, readonly [number, number]>();
    for (const market of markets) if (market.center) centers.set(market.code, market.center);
    let longitude = 10.4;
    let latitude = 45;
    let targetLongitude = longitude;
    let targetLatitude = latitude;
    let zoom = 1;
    let targetZoom = zoom;
    let frame = 0;
    let width = 0;
    let height = 0;
    let active = current.current;
    let drag: { x: number; y: number; lon: number; lat: number; moved: boolean } | null = null;
    let documentVisible = document.visibilityState !== "hidden";

    function unavailable() {
      if (abort.signal.aborted) return;
      failed = true;
      setState("unavailable");
    }
    function canRender() {
      return visibleRef.current && documentVisible;
    }
    function pause() {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      if (revealFrame) window.cancelAnimationFrame(revealFrame);
      revealFrame = 0;
    }
    function requestRender() {
      if (!canRender()) return;
      if (!frame) frame = window.requestAnimationFrame(draw);
    }
    function draw() {
      frame = 0;
      if (!canRender() || failed || !earthReady || !geographyReady || !width || !height) return;
      if (!revealed) {
        longitude = targetLongitude;
        latitude = targetLatitude;
        zoom = targetZoom;
      }
      const factor = reduceMotion ? 1 : .16;
      longitude = THREE.MathUtils.lerp(longitude, targetLongitude, factor);
      latitude = THREE.MathUtils.lerp(latitude, targetLatitude, factor);
      zoom = THREE.MathUtils.lerp(zoom, targetZoom, factor);
      globe.quaternion.setFromAxisAngle(yAxis, -THREE.MathUtils.degToRad(longitude))
        .premultiply(pitch.setFromAxisAngle(xAxis, THREE.MathUtils.degToRad(latitude)));
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      if (!revealed && !revealFrame) {
        // Reveal only after the complete, correctly sized first frame has been painted.
        revealFrame = window.requestAnimationFrame(() => {
          revealFrame = 0;
          if (abort.signal.aborted || failed || !canRender()) return;
          revealed = true;
          setState("ready");
        });
      }

      const center = active && centers.get(active.code);
      if (label) label.hidden = true;
      if (center && label) {
        cameraFacing.copy(vector(center)).applyQuaternion(globe.quaternion);
        const visible = cameraFacing.z > .24;
        cameraFacing.project(camera);
        const x = (cameraFacing.x / 2 + .5) * width;
        const y = (.5 - cameraFacing.y / 2) * height;
        label.hidden = relationshipData.current.some(item => item.market.code === active?.code) || !visible || x < 22 || x > width - 22 || y < 34 || y > height - 15;
        label.style.left = `${x}px`;
        label.style.top = `${y}px`;
        label.dataset.side = x > width - 125 ? "left" : "right";
      }
      const projected: { node: HTMLButtonElement; x: number; y: number; size: number }[] = [];
      for (const item of relationshipData.current) {
        const node = markerNodes.current.get(item.market.code);
        const center = centers.get(item.market.code);
        if (!node || !center) { if (node) node.hidden = true; continue; }
        cameraFacing.copy(vector(center)).applyQuaternion(globe.quaternion);
        const visible = cameraFacing.z > .24;
        cameraFacing.project(camera);
        const x = (cameraFacing.x / 2 + .5) * width;
        const y = (.5 - cameraFacing.y / 2) * height;
        node.hidden = !visible || x < 15 || x > width - 15 || y < 15 || y > height - 15;
        if (node.hidden) continue;
        node.style.left = `${x}px`;
        node.style.top = `${y}px`;
        projected.push({ node, x, y, size: Math.max(40, String(item.activeDeals).length * 11 + 18) });
      }
      for (const point of projected) {
        const hasRoom = projected.every(other => other === point ||
          Math.hypot(point.x - other.x, point.y - other.y) >= (point.size + other.size) / 2 - 14);
        point.node.dataset.showCount = String(zoom >= 1.65 && hasRoom);
      }
      if (Math.abs(longitude - targetLongitude) + Math.abs(latitude - targetLatitude) > .005 ||
          Math.abs(zoom - targetZoom) > .0004) requestRender();
    }
    function resize() {
      if (!host) return;
      width = host.clientWidth;
      height = host.clientHeight;
      const scale = Math.min(width, height) / 2.48;
      if (!scale) return;
      camera.left = -width / (2 * scale);
      camera.right = -camera.left;
      camera.top = height / (2 * scale);
      camera.bottom = -camera.top;
      renderer.setSize(width, height);
      requestRender();
    }
    function focus(market?: Market) {
      active = market;
      highlight.context.clearRect(0, 0, 4096, 2048);
      const shape = market && byCode.get(market.code);
      if (shape) {
        highlight.context.beginPath();
        highlight.path(shape);
        highlight.context.fillStyle = "rgba(255,255,255,.46)";
        highlight.context.fill();
        highlight.context.strokeStyle = "white";
        highlight.context.lineWidth = 3.5;
        highlight.context.stroke();
      }
      highlight.texture.needsUpdate = true;
      const center = market ? centers.get(market.code) : [10.4, 45 / .85] as const;
      if (center) {
        const [lon, lat] = center;
        const delta = THREE.MathUtils.euclideanModulo(lon - longitude + 180, 360) - 180;
        targetLongitude = longitude + delta;
        targetLatitude = lat * .85;
      }
      requestRender();
    }
    function zoomBy(factor: number) {
      targetZoom = THREE.MathUtils.clamp(targetZoom * factor, .78, 6);
      requestRender();
    }
    function pick(event: PointerEvent) {
      const bounds = canvas.getBoundingClientRect();
      const click = new THREE.Vector2((event.clientX - bounds.left) / width * 2 - 1, 1 - (event.clientY - bounds.top) / height * 2);
      ray.setFromCamera(click, camera);
      const hit = ray.intersectObject(globe)[0];
      if (!hit?.uv) return undefined;
      const coords: [number, number] = [hit.uv.x * 360 - 180, hit.uv.y * 180 - 90];
      const small = markets.filter(({ code }) => !byCode.has(code) || pointMarkets.has(code));
      const nearest = small.flatMap((market) => {
        const center = centers.get(market.code);
        if (!center) return [];
        const projected = vector(center).applyQuaternion(globe.quaternion);
        if (projected.z < .35) return [];
        projected.project(camera);
        const distance = Math.hypot((projected.x - click.x) * width / 2, (projected.y - click.y) * height / 2);
        return distance < 6 ? [{ market, distance }] : [];
      }).sort((a, b) => a.distance - b.distance)[0];
      return nearest?.market ?? markets.find(({ code }) => {
        const country = byCode.get(code);
        return country && geoContains(country, coords);
      });
    }

    function pointerDown(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add(styles.dragging);
      drag = { x: event.clientX, y: event.clientY, lon: longitude, lat: latitude, moved: false };
    }
    function pointerMove(event: PointerEvent) {
      if (!event.isPrimary) return;
      if (!drag) {
        canvas.style.cursor = pick(event) ? "pointer" : "grab";
        return;
      }
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      const sensitivity = 150 / (Math.min(width, height) * zoom);
      targetLongitude = drag.lon - dx * sensitivity;
      targetLatitude = THREE.MathUtils.clamp(drag.lat + dy * sensitivity, -85, 85);
      requestRender();
    }
    function pointerUp(event: PointerEvent) {
      if (!event.isPrimary) return;
      if (drag && !drag.moved && event.type === "pointerup") {
        const market = pick(event);
        if (market) select.current(market);
      }
      drag = null;
      canvas.classList.remove(styles.dragging);
    }
    function wheel(event: WheelEvent) {
      event.preventDefault();
      zoomBy(Math.exp(-Math.sign(event.deltaY) * .11));
    }

    controller.current = {
      focus,
      refresh: requestRender,
      setVisible: (nextVisible) => {
        visibleRef.current = nextVisible;
        if (!nextVisible) {
          pause();
          return;
        }
        resize();
        requestRender();
      },
      command: (command) => {
        if (command === "reset") {
          targetZoom = 1;
          focus(active);
        } else zoomBy(command === "in" ? 1.22 : 1 / 1.22);
      },
    };
    canvas.addEventListener("pointerdown", pointerDown);
    canvas.addEventListener("pointermove", pointerMove);
    canvas.addEventListener("pointerup", pointerUp);
    canvas.addEventListener("pointercancel", pointerUp);
    canvas.addEventListener("lostpointercapture", pointerUp);
    canvas.addEventListener("wheel", wheel, { passive: false });
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    const onVisibilityChange = () => {
      documentVisible = document.visibilityState !== "hidden";
      if (!documentVisible) pause();
      else if (visibleRef.current) {
        resize();
        requestRender();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    fetch("/compliance/countries.json", { signal: abort.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Country geography could not be loaded");
        return response.json() as Promise<Atlas>;
      })
      .then((atlas) => {
        if (abort.signal.aborted) return;
        for (const country of feature(atlas, atlas.objects.countries).features) {
          const market = findMarket(country);
          if (!market) continue;
          byCode.set(market.code, country);
          if (!centers.has(market.code)) centers.set(market.code, geoCentroid(country));
        }
        border.context.beginPath();
        border.path(geoGraticule10());
        border.context.lineWidth = 1;
        border.context.strokeStyle = "rgba(255,255,255,.13)";
        border.context.stroke();
        border.context.beginPath();
        border.path(mesh(atlas, atlas.objects.countries));
        border.context.strokeStyle = "rgba(255,255,255,.7)";
        border.context.lineWidth = 1.45;
        border.context.stroke();
        border.context.fillStyle = "rgba(255,255,255,.88)";
        for (const code of pointMarkets) {
          const location = centers.get(code);
          const projected = location && border.projection([...location]);
          if (!projected) continue;
          border.context.beginPath();
          border.context.arc(projected[0], projected[1], 4.5, 0, Math.PI * 2);
          border.context.fill();
        }
        border.texture.needsUpdate = true;
        geographyReady = true;
        focus(current.current);
      })
      .catch(unavailable);
    resize();

    return () => {
      abort.abort();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(revealFrame);
      controller.current = null;
      canvas.remove();
      geometry.dispose();
      earth.dispose();
      border.texture.dispose();
      highlight.texture.dispose();
      material.dispose();
      glowMaterial.dispose();
      renderer.dispose();
    };
  }, []);

  return <>
    <div className={styles.surface} ref={surface} data-ready={state === "ready"} data-market={selected?.code} hidden={state === "unavailable"}>
      <div className={styles.pin} ref={pin} hidden aria-hidden="true" />
      {relationships.map(item => <button type="button" key={item.market.code} hidden={state !== "ready"}
        ref={node => { if (node) markerNodes.current.set(item.market.code, node); else markerNodes.current.delete(item.market.code); }}
        className={styles.companyPin} aria-pressed={selected?.code === item.market.code}
        aria-label={`${item.market.name}商机标记：${item.activeDeals} 个活跃商机`}
        title={`${item.market.name} · ${item.activeDeals} 个活跃商机`}
        onClick={() => select.current(item.market)}>
        <svg className={styles.pinIcon} viewBox="0 0 16 20" aria-hidden="true" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <defs>
            <linearGradient id={`${pinGradientId}-${item.market.code}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#cd8b78" />
              <stop offset="48%" stopColor="#b46858" />
              <stop offset="100%" stopColor="#8a493f" />
            </linearGradient>
          </defs>
          <path d="M14 7c0 4.5-6 11-6 11S2 11.5 2 7a6 6 0 1 1 12 0Z" fill={`url(#${pinGradientId}-${item.market.code})`} stroke="#713b33" strokeOpacity=".45" strokeWidth=".35" />
          <circle cx="8" cy="7" r="2.3" fill="white" stroke="none" />
        </svg>
        <span className={styles.pinCount} aria-hidden="true">{item.activeDeals}</span>
      </button>)}
    </div>
    <div className={styles.fallback} data-loading={state === "loading"} role="status" aria-hidden={state !== "loading"}>正在加载地球…</div>
    {state === "unavailable" ? <p className={styles.fallback} data-loading="true" role="status">地球暂不可用，可通过国家选择器筛选。</p> : null}
    {state === "ready" ? <div className={styles.globeFooter}><div className={styles.controls}>
        <button type="button" title="重置视角" aria-label="重置视角" onClick={() => controller.current?.command("reset")}><Icon name="refresh" size={16} /></button>
        <button type="button" aria-label="缩小" onClick={() => controller.current?.command("out")}>−</button>
        <button type="button" aria-label="放大" onClick={() => controller.current?.command("in")}>+</button>
    </div></div> : null}
  </>;
}
