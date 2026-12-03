// The WebGL2 renderer of the opt-in 3D view (ADR 0044, 0045). Hand-written and dependency-free.
//
//   - Programs for instanced primitives (the rigs' boxes and ellipsoids), plain meshes (extruded polygons, the room)
//     and camera-facing sprites (particles, glows, blob shadows, floor rings).
//   - One lighting model: theme ambient with contact occlusion, the party's lantern (the one light that casts shadows,
//     through a shadow map), up to eight flickering torches, Blinn-Phong highlights, a rim light and fog.
//   - Procedural surfaces: every mesh vertex carries a material id and the fragment shader textures it - bump-mapped
//     flagstones, bricks and stone blocks, wood grain, iron, cloth - with screen-space derivative bump mapping, so no
//     image assets are needed.
//   - A post pass: the scene renders multisampled into a framebuffer, then bright parts bloom and the frame gets a
//     vignette and a light grade. If any of that is unavailable, the scene draws straight to the canvas.
import type { Mat4, Vec3 } from "./math.ts";
import type { Rgb } from "./extrude.ts";

export const MAX_LIGHTS = 8;
const SHADOW_SIZE = 1024;

const COMMON = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { return noise(p) * 0.55 + noise(p * 2.1 + 7.3) * 0.28 + noise(p * 4.3 + 1.7) * 0.17; }
vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }`;

const LIGHTING = `
uniform vec3 uSky, uGround, uRim, uFog, uEye, uLanternPos, uLanternColor;
uniform float uFogDensity, uExposure, uShadowOn, uHalfWidth;
uniform int uLightCount;
uniform vec3 uLightPos[${MAX_LIGHTS}];
uniform vec3 uLightColor[${MAX_LIGHTS}];
uniform mat4 uShadowMat;
uniform highp sampler2DShadow uShadow;

float shadowAt(vec3 wp, vec3 n) {
  if (uShadowOn < 0.5) return 1.0;
  vec4 sp = uShadowMat * vec4(wp + n * 0.05, 1.0);
  vec3 c = sp.xyz / sp.w * 0.5 + 0.5;
  if (sp.w <= 0.0 || c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0) return 1.0;
  float s = 0.0;
  vec2 texel = vec2(1.4 / ${SHADOW_SIZE}.0);
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) s += texture(uShadow, vec3(c.xy + vec2(float(i), float(j)) * texel, c.z - 0.0012));
  return s / 9.0;
}

vec3 lightUp(vec3 albedo, vec3 n, vec3 wp, float rough, float spec, float ao, float rim) {
  vec3 V = normalize(uEye - wp);
  float shine = mix(90.0, 6.0, rough);
  vec3 col = albedo * mix(uGround, uSky, n.y * 0.5 + 0.5) * ao;
  vec3 L = uLanternPos - wp;
  float d = length(L);
  L /= d;
  float sh = shadowAt(wp, n);
  vec3 H = normalize(L + V);
  col += (albedo * max(dot(n, L), 0.0) + spec * pow(max(dot(n, H), 0.0), shine)) * uLanternColor * sh / (1.0 + d * d * 0.03);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec3 T = uLightPos[i] - wp;
    float dt = length(T);
    T /= dt;
    vec3 Ht = normalize(T + V);
    float wrap = max(dot(n, T) * 0.8 + 0.2, 0.0);
    col += (albedo * wrap * ao + spec * pow(max(dot(n, Ht), 0.0), shine)) * uLightColor[i] / (1.0 + dt * dt * 0.28);
  }
  col += uRim * pow(1.0 - max(dot(n, V), 0.0), 3.0) * 0.35 * ao * rim;
  return col;
}

vec3 finish(vec3 col, vec3 wp) {
  float dist = length(wp - uEye);
  float f = 1.0 - exp(-dist * uFogDensity);
  f = max(f, (1.0 - smoothstep(-1.5, 0.5, wp.y)) * 0.8);
  col = mix(col, toLinear(uFog), clamp(f, 0.0, 1.0));
  col *= uExposure;
  col = col * (2.51 * col + 0.03) / (col * (2.43 * col + 0.59) + 0.14);
  return pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
}`;

const INST_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 iCenter;
layout(location=3) in vec3 iSize;
layout(location=4) in float iRot;
layout(location=5) in vec3 iColor;
layout(location=6) in float iEmit;
layout(location=7) in float iAo;
uniform mat4 uModel, uViewProj;
uniform float uOutline, uOutlineMode;
out vec3 vWorld; out vec3 vNormal; out vec3 vColor; out float vEmit; out float vMat; out float vAo;
void main() {
  vec3 size = iSize + vec3(uOutline * uOutlineMode);
  vec3 p = aPos * size;
  float c = cos(iRot), s = sin(iRot);
  p = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z) + iCenter;
  // Boxes shade as if their edges were rounded: the normal leans toward the corner it is near.
  vec3 n0 = uOutlineMode > 1.5 ? normalize(aNormal + aPos * 1.1) : aNormal;
  vec3 n = n0 / max(iSize, vec3(0.001));
  n = vec3(c * n.x - s * n.y, s * n.x + c * n.y, n.z);
  vec4 w = uModel * vec4(p, 1.0);
  vWorld = w.xyz; vNormal = normalize(mat3(uModel) * n); vColor = iColor; vEmit = iEmit; vMat = 0.0; vAo = iAo;
  gl_Position = uViewProj * w;
}`;

const MESH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=3) in float aEmit;
layout(location=4) in float aMat;
uniform mat4 uModel, uViewProj;
uniform float uOutline;
out vec3 vWorld; out vec3 vNormal; out vec3 vColor; out float vEmit; out float vMat; out float vAo;
void main() {
  vec4 w = uModel * vec4(aPos + aNormal * uOutline, 1.0);
  vWorld = w.xyz; vNormal = normalize(mat3(uModel) * aNormal); vColor = aColor; vEmit = aEmit; vMat = aMat; vAo = 1.0;
  gl_Position = uViewProj * w;
}`;

const SOLID_FS = `#version 300 es
precision highp float;
in vec3 vWorld; in vec3 vNormal; in vec3 vColor; in float vEmit; in float vMat; in float vAo;
uniform vec4 uFlash;
uniform vec3 uOutlineColor;
uniform float uOutlinePass, uRig;
out vec4 outColor;
${COMMON}
${LIGHTING}
vec3 bump(vec3 n, vec3 wp, float h, float strength) {
  vec3 dpdx = dFdx(wp), dpdy = dFdy(wp);
  float dhdx = dFdx(h), dhdy = dFdy(h);
  vec3 r1 = cross(dpdy, n), r2 = cross(n, dpdx);
  float det = dot(dpdx, r1);
  if (abs(det) < 1e-8) return n;
  vec3 grad = sign(det) * (dhdx * r1 + dhdy * r2);
  return normalize(abs(det) * n - strength * grad);
}
/** Stone courses: returns the bevelled height (0 in the joints, 1 on the faces) and the cell for colour variation. */
vec2 courses(vec2 uv, vec2 size, float stagger, out vec2 cell) {
  float row = floor(uv.y / size.y);
  vec2 q = vec2(uv.x / size.x + mod(row, 2.0) * stagger + hash(vec2(row, 3.1)) * 0.3, uv.y / size.y);
  cell = floor(q);
  vec2 f = fract(q);
  float e = min(min(f.x, 1.0 - f.x) * size.x, min(f.y, 1.0 - f.y) * size.y);
  return vec2(smoothstep(0.0, 0.07, e), e);
}
void main() {
  if (uOutlinePass > 0.5) { outColor = vec4(finish(toLinear(uOutlineColor), vWorld), 1.0); return; }
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 albedo = toLinear(vColor);
  vec3 wp = vWorld;
  float rough = 0.6, spec = 0.18, ao = vAo;
  int mat = int(vMat + 0.5);
  if (vEmit > 0.5) { outColor = vec4(finish(albedo * 2.2 + 0.1, wp), 1.0); return; }
  if (mat == 1) {
    vec2 cell;
    vec2 c = courses(wp.xz, vec2(1.15, 0.95), 0.5, cell);
    float grain = fbm(wp.xz * 3.0 + cell * 5.0);
    float crack = smoothstep(0.009, 0.0, abs(fbm(wp.xz * 1.6 + cell) - 0.5)) * step(0.72, hash(cell + 4.1)) * 0.4;
    float h = c.x * (0.85 + 0.15 * grain) - crack * c.x;
    n = bump(n, wp, h * 0.06, 1.0);
    albedo *= (0.72 + 0.4 * hash(cell)) * mix(0.35, 1.0, c.x) * (0.85 + 0.3 * grain) * (1.0 - crack * 0.5);
    rough = mix(0.25, 0.75, grain);
    spec = 0.22 * c.x;
    ao *= mix(0.55, 1.0, smoothstep(0.0, 1.4, uHalfWidth - abs(wp.x)));
  } else if (mat == 2 || mat == 3) {
    vec3 a = abs(n);
    vec2 uv = a.y > 0.6 ? wp.xz : (a.x > a.z ? vec2(wp.z, wp.y) : vec2(wp.x, wp.y));
    vec2 cell;
    vec2 c = mat == 2 ? courses(uv, vec2(0.9, 0.42), 0.5, cell) : courses(uv, vec2(0.75, 0.55), 0.5, cell);
    float grain = fbm(uv * 4.0 + cell * 3.0);
    float h = c.x * (0.8 + 0.2 * grain);
    n = bump(n, wp, h * 0.05, 1.0);
    albedo *= (0.75 + 0.35 * hash(cell)) * mix(0.4, 1.0, c.x) * (0.8 + 0.35 * grain);
    float moss = smoothstep(0.62, 0.8, fbm(uv * 0.7 + 11.0)) * (1.0 - smoothstep(0.0, 2.5, wp.y));
    albedo = mix(albedo, albedo * vec3(0.55, 0.75, 0.5), moss * 0.6);
    rough = 0.8; spec = 0.08;
    ao *= mix(0.5, 1.0, smoothstep(0.0, 0.9, wp.y));
  } else if (mat == 4) {
    vec3 a = abs(n);
    vec2 uv = a.y > 0.6 ? wp.xz : (a.x > a.z ? vec2(wp.z, wp.y) : vec2(wp.x, wp.y));
    float g = sin(uv.x * 38.0 + fbm(uv * vec2(2.0, 14.0)) * 9.0) * 0.5 + 0.5;
    n = bump(n, wp, g * 0.01, 1.0);
    albedo *= 0.7 + 0.45 * g;
    rough = 0.7; spec = 0.12;
  } else if (mat == 5) {
    float g = fbm(wp.xy * 9.0 + wp.z * 4.0);
    albedo *= 0.8 + 0.4 * g;
    rough = 0.28; spec = 0.9;
  } else if (mat == 6) {
    float weave = sin(wp.x * 90.0) * sin(wp.y * 90.0) * 0.5 + 0.5;
    albedo *= 0.85 + 0.25 * weave;
    rough = 0.95; spec = 0.03;
  } else if (mat == 7) {
    rough = 1.0; spec = 0.0;
  } else if (uRig > 0.5) {
    // Creatures: a soft sheen and a little surface variation, and they darken toward the floor.
    albedo *= 0.9 + 0.2 * noise(wp.xy * 14.0 + wp.z * 7.0);
    rough = 0.5; spec = 0.2;
    ao *= mix(0.7, 1.0, smoothstep(0.0, 0.5, wp.y));
  }
  vec3 col = lightUp(albedo, n, wp, rough, spec, ao, uRig > 0.5 ? 1.0 : 0.1);
  col = mix(finish(col, wp), uFlash.rgb, uFlash.a);
  outColor = vec4(col, 1.0);
}`;

const DEPTH_INST_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=2) in vec3 iCenter;
layout(location=3) in vec3 iSize;
layout(location=4) in float iRot;
uniform mat4 uModel, uViewProj;
void main() {
  vec3 p = aPos * iSize;
  float c = cos(iRot), s = sin(iRot);
  p = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z) + iCenter;
  gl_Position = uViewProj * uModel * vec4(p, 1.0);
}`;

const DEPTH_MESH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uModel, uViewProj;
void main() { gl_Position = uViewProj * uModel * vec4(aPos, 1.0); }`;

const DEPTH_FS = `#version 300 es
precision mediump float;
out vec4 outColor;
void main() { outColor = vec4(1.0); }`;

const SPRITE_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 iPos;
layout(location=2) in float iSize;
layout(location=3) in vec4 iColor;
uniform mat4 uViewProj;
uniform vec3 uRight, uUp;
uniform float uFloor;
out vec2 vUv; out vec4 vColor; out vec3 vWorld;
void main() {
  vec3 p = uFloor > 0.5 && uFloor < 2.5 ? iPos + vec3(aCorner.x * iSize, 0.0, aCorner.y * iSize * 0.55) : iPos + (uRight * aCorner.x + uUp * aCorner.y) * iSize;
  vUv = aCorner; vColor = iColor; vWorld = p;
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

const SPRITE_FS = `#version 300 es
precision highp float;
in vec2 vUv; in vec4 vColor; in vec3 vWorld;
uniform float uFloor, uExposure, uFogDensity;
uniform vec3 uEye;
out vec4 outColor;
void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float fade = exp(-length(vWorld - uEye) * uFogDensity * 0.8);
  if (uFloor > 0.5 && uFloor < 1.5) { outColor = vec4(0.0, 0.0, 0.0, vColor.a * (1.0 - r2) * (1.0 - r2)); return; }
  if (uFloor > 2.5) { float soft = (1.0 - r2) * (1.0 - r2); outColor = vec4(vColor.rgb * uExposure, vColor.a * soft * fade); return; }
  if (uFloor > 1.5) { float r = sqrt(r2); float ring = smoothstep(0.55, 0.8, r) * (1.0 - smoothstep(0.85, 1.0, r)); outColor = vec4(vColor.rgb * (ring + 0.25 * (1.0 - r2)) * vColor.a * uExposure, 0.0); return; }
  float soft = exp(-r2 * 3.2) + 0.6 * exp(-r2 * 18.0);
  outColor = vec4(vColor.rgb * soft * vColor.a * uExposure * fade, 0.0);
}`;

const GLOW_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aColor;
layout(location=2) in float aEdge;
uniform mat4 uViewProj;
out vec4 vColor; out float vEdge; out vec3 vWorld;
void main() { vColor = aColor; vEdge = aEdge; vWorld = aPos; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

const GLOW_FS = `#version 300 es
precision highp float;
in vec4 vColor; in float vEdge; in vec3 vWorld;
uniform float uExposure, uFogDensity;
uniform vec3 uEye;
out vec4 outColor;
void main() {
  float f = pow(max(0.0, 1.0 - vEdge * vEdge), 1.5);
  float fade = exp(-length(vWorld - uEye) * uFogDensity * 0.6);
  outColor = vec4(vColor.rgb * vColor.a * f * uExposure * fade, 0.0);
}`;

const POST_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
out vec2 vUv;
void main() { vUv = aCorner * 0.5 + 0.5; gl_Position = vec4(aCorner, 0.0, 1.0); }`;

const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  outColor = vec4(c * smoothstep(0.55, 0.95, l), 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;
out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb * 0.227;
  c += (texture(uTex, vUv + uStep * 1.38).rgb + texture(uTex, vUv - uStep * 1.38).rgb) * 0.316;
  c += (texture(uTex, vUv + uStep * 3.23).rgb + texture(uTex, vUv - uStep * 3.23).rgb) * 0.07;
  outColor = vec4(c, 1.0);
}`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene, uBloom;
uniform float uBloomStrength, uTime;
uniform vec3 uTint;
out vec4 outColor;
void main() {
  vec3 c = texture(uScene, vUv).rgb + texture(uBloom, vUv).rgb * uBloomStrength;
  // A gentle grade: a touch more contrast and saturation, shadows lifted toward the theme's tint, a vignette.
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 1.12);
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.25);
  c += uTint * (1.0 - smoothstep(0.0, 0.35, l)) * 0.06;
  vec2 d = vUv - 0.5;
  c *= 1.0 - dot(d, d) * 0.9;
  c += (fract(sin(dot(vUv * 913.0 + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  outColor = vec4(c, 1.0);
}`;

function sphere(segU = 14, segV = 10): Float32Array {
  const out: number[] = [];
  const pt = (i: number, j: number): Vec3 => { const th = (i / segU) * Math.PI * 2, ph = (j / segV) * Math.PI; return [Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th)]; };
  for (let j = 0; j < segV; j++) for (let i = 0; i < segU; i++) {
    const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
    for (const p of [a, b, c, a, c, d]) out.push(p[0], p[1], p[2], p[0], p[1], p[2]);
  }
  return new Float32Array(out);
}

function cube(): Float32Array {
  const out: number[] = [], h = 0.5;
  const faces: [Vec3, Vec3[]][] = [
    [[0, 0, 1], [[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]]],
    [[0, 0, -1], [[h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h]]],
    [[1, 0, 0], [[h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h]]],
    [[-1, 0, 0], [[-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]]],
    [[0, 1, 0], [[-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h]]],
    [[0, -1, 0], [[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]]],
  ];
  for (const [n, q] of faces) for (const i of [0, 1, 2, 0, 2, 3]) out.push(q[i][0], q[i][1], q[i][2], n[0], n[1], n[2]);
  return new Float32Array(out);
}

export type Lighting = {
  sky: Rgb; ground: Rgb; rim: Rgb; fog: Rgb; fogDensity: number; eye: Vec3; exposure: number; halfWidth: number;
  lantern: { p: Vec3; color: Rgb; intensity: number };
  lights: { p: Vec3; color: Rgb; intensity: number }[];
};

export type Sprite = { p: Vec3; size: number; color: Rgb; alpha: number };

type Program = { prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
type Target = { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number };

const lin = (c: Rgb, k = 1): Rgb => [Math.pow(c[0], 2.2) * k, Math.pow(c[1], 2.2) * k, Math.pow(c[2], 2.2) * k];

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private inst: Program;
  private mesh: Program;
  private sprite: Program;
  private depthInst: Program;
  private depthMesh: Program;
  private glow: Program;
  private glowVao: WebGLVertexArrayObject;
  private glowBuffer: WebGLBuffer;
  private bright: Program | null = null;
  private blur: Program | null = null;
  private composite: Program | null = null;
  private cubeVao: WebGLVertexArrayObject;
  private sphereVao: WebGLVertexArrayObject;
  private meshVao: WebGLVertexArrayObject;
  private spriteVao: WebGLVertexArrayObject;
  private quadVao: WebGLVertexArrayObject;
  private cubeCount: number;
  private sphereCount: number;
  private instBuffers: WebGLBuffer[];
  private meshBuffer: WebGLBuffer;
  private spriteBuffer: WebGLBuffer;
  private spriteData = new Float32Array(4096 * 8);
  private staticMeshes = new Map<string, { buffer: WebGLBuffer; count: number }>();
  private shadowFb: WebGLFramebuffer | null = null;
  private shadowTex: WebGLTexture | null = null;
  private msFb: WebGLFramebuffer | null = null;
  private msColor: WebGLRenderbuffer | null = null;
  private msDepth: WebGLRenderbuffer | null = null;
  private sceneTarget: Target | null = null;
  private bloomA: Target | null = null;
  private bloomB: Target | null = null;
  private size = { w: 0, h: 0 };
  private post = true;
  private samples = 4;
  private time = 0;
  private identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  viewProj: Mat4 = new Float32Array(16);
  shadowMat: Mat4 = new Float32Array(16);
  shadowOn = false;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: true, powerPreference: "high-performance", preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;
    this.inst = this.program(INST_VS, SOLID_FS);
    this.mesh = this.program(MESH_VS, SOLID_FS);
    this.sprite = this.program(SPRITE_VS, SPRITE_FS);
    this.depthInst = this.program(DEPTH_INST_VS, DEPTH_FS);
    this.depthMesh = this.program(DEPTH_MESH_VS, DEPTH_FS);
    this.glow = this.program(GLOW_VS, GLOW_FS);
    this.glowBuffer = gl.createBuffer()!;
    this.glowVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.glowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glowBuffer);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 28);
    gl.bindVertexArray(null);
    const cubeData = cube(), sphereData = sphere();
    this.cubeCount = cubeData.length / 6; this.sphereCount = sphereData.length / 6;
    this.instBuffers = [gl.createBuffer()!, gl.createBuffer()!];
    this.cubeVao = this.instancedVao(cubeData, this.instBuffers[0]);
    this.sphereVao = this.instancedVao(sphereData, this.instBuffers[1]);
    this.meshBuffer = gl.createBuffer()!;
    this.meshVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.meshBuffer);
    this.meshAttribs();
    this.spriteBuffer = gl.createBuffer()!;
    this.spriteVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.spriteVao);
    const corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
    const S = 32;
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, S, 0); gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, S, 12); gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, S, 16); gl.vertexAttribDivisor(3, 1);
    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindVertexArray(null);
    try { this.setupShadow(); } catch (error) { console.warn("3D shadows unavailable", error); this.shadowFb = null; }
    try {
      this.bright = this.program(POST_VS, BRIGHT_FS);
      this.blur = this.program(POST_VS, BLUR_FS);
      this.composite = this.program(POST_VS, COMPOSITE_FS);
      this.samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
    } catch (error) { console.warn("3D post-processing unavailable", error); this.post = false; }
  }

  private program(vs: string, fs: string): Program {
    const gl = this.gl, prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error("shader: " + gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link: " + gl.getProgramInfoLog(prog));
    const u: Program["u"] = {};
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(prog, i)!; const name = info.name.replace(/\[0\]$/, ""); u[name] = gl.getUniformLocation(prog, info.name); }
    return { prog, u };
  }

  private instancedVao(geometry: Float32Array, instBuffer: WebGLBuffer): WebGLVertexArrayObject {
    const gl = this.gl, vao = gl.createVertexArray()!, geo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, geo);
    gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuffer);
    const S = 48;
    const attr = (loc: number, size: number, offset: number) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, S, offset); gl.vertexAttribDivisor(loc, 1); };
    attr(2, 3, 0); attr(3, 3, 12); attr(4, 1, 24); attr(5, 3, 28); attr(6, 1, 40); attr(7, 1, 44);
    gl.bindVertexArray(null);
    return vao;
  }

  private meshAttribs() {
    const gl = this.gl, S = 44;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, S, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, S, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, S, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, S, 36);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, S, 40);
  }

  private setupShadow() {
    const gl = this.gl;
    this.shadowTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    this.shadowFb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    // Some drivers want a colour attachment even for a depth-only pass.
    const color = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA4, SHADOW_SIZE, SHADOW_SIZE);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) throw new Error("shadow framebuffer incomplete");
  }

  private target(w: number, h: number, old: Target | null): Target {
    const gl = this.gl;
    if (old && old.w === w && old.h === h) return old;
    if (old) { gl.deleteTexture(old.tex); gl.deleteFramebuffer(old.fb); }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("target incomplete");
    return { fb, tex, w, h };
  }

  /** (Re)creates the post-processing targets for a canvas size; turns post-processing off if they cannot be made. */
  private ensureTargets(w: number, h: number) {
    if (!this.post || (this.size.w === w && this.size.h === h)) return;
    const gl = this.gl;
    try {
      if (this.msColor) gl.deleteRenderbuffer(this.msColor);
      if (this.msDepth) gl.deleteRenderbuffer(this.msDepth);
      if (this.msFb) gl.deleteFramebuffer(this.msFb);
      this.msFb = gl.createFramebuffer()!;
      this.msColor = gl.createRenderbuffer()!;
      this.msDepth = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.msColor);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.RGBA8, w, h);
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.msDepth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH_COMPONENT24, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.msColor);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.msDepth);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("multisample target incomplete");
      this.sceneTarget = this.target(w, h, this.sceneTarget);
      const bw = Math.max(1, w >> 2), bh = Math.max(1, h >> 2);
      this.bloomA = this.target(bw, bh, this.bloomA);
      this.bloomB = this.target(bw, bh, this.bloomB);
      this.size = { w, h };
    } catch (error) {
      console.warn("3D post-processing unavailable", error);
      this.post = false;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private applyLighting(p: Program, l: Lighting) {
    const gl = this.gl, u = p.u;
    gl.uniform3fv(u.uSky, lin(l.sky)); gl.uniform3fv(u.uGround, lin(l.ground)); gl.uniform3fv(u.uRim, lin(l.rim));
    gl.uniform3fv(u.uFog, l.fog); gl.uniform3fv(u.uEye, l.eye);
    gl.uniform1f(u.uFogDensity, l.fogDensity); gl.uniform1f(u.uExposure, l.exposure); gl.uniform1f(u.uHalfWidth, l.halfWidth);
    gl.uniform3fv(u.uLanternPos, l.lantern.p); gl.uniform3fv(u.uLanternColor, lin(l.lantern.color, l.lantern.intensity));
    const n = Math.min(MAX_LIGHTS, l.lights.length), pos = new Float32Array(MAX_LIGHTS * 3), col = new Float32Array(MAX_LIGHTS * 3);
    for (let i = 0; i < n; i++) { const li = l.lights[i]; pos.set(li.p, i * 3); col.set(lin(li.color, li.intensity), i * 3); }
    gl.uniform1i(u.uLightCount, n); gl.uniform3fv(u.uLightPos, pos); gl.uniform3fv(u.uLightColor, col);
    gl.uniform1f(u.uShadowOn, this.shadowOn ? 1 : 0);
    gl.uniformMatrix4fv(u.uShadowMat, false, this.shadowMat);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.uniform1i(u.uShadow, 0);
  }

  /** For devices that cannot keep up: no shadow map, no multisampling or bloom. */
  lowPower() {
    this.shadowFb = null;
    this.shadowOn = false;
    this.post = false;
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }

  // ---- shadow pass -------------------------------------------------------------------------------------------------

  /** Starts the lantern's shadow map; returns false if shadows are unavailable. */
  beginShadow(lightViewProj: Mat4): boolean {
    if (!this.shadowFb) { this.shadowOn = false; return false; }
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFb);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2, 4);
    this.shadowMat = lightViewProj;
    this.shadowOn = true;
    return true;
  }

  shadowRig(model: Mat4, boxes: Float32Array, spheres: Float32Array, mesh: Float32Array) {
    const gl = this.gl, p = this.depthInst;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.shadowMat);
    gl.uniformMatrix4fv(p.u.uModel, false, model);
    for (const [vao, buf, data, count] of [[this.cubeVao, this.instBuffers[0], boxes, this.cubeCount], [this.sphereVao, this.instBuffers[1], spheres, this.sphereCount]] as const) {
      const n = data.length / 12;
      if (n === 0) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, count, n);
    }
    if (mesh.length > 0) {
      const m = this.depthMesh;
      gl.useProgram(m.prog);
      gl.uniformMatrix4fv(m.u.uViewProj, false, this.shadowMat);
      gl.uniformMatrix4fv(m.u.uModel, false, model);
      gl.bindVertexArray(this.meshVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.DYNAMIC_DRAW);
      this.meshAttribs();
      gl.drawArrays(gl.TRIANGLES, 0, mesh.length / 11);
    }
    gl.bindVertexArray(null);
  }

  shadowStatic(key: string) {
    const entry = this.staticMeshes.get(key);
    if (!entry || entry.count === 0) return;
    const gl = this.gl, m = this.depthMesh;
    gl.useProgram(m.prog);
    gl.uniformMatrix4fv(m.u.uViewProj, false, this.shadowMat);
    gl.uniformMatrix4fv(m.u.uModel, false, this.identity);
    gl.bindVertexArray(this.meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
    this.meshAttribs();
    gl.drawArrays(gl.TRIANGLES, 0, entry.count);
    gl.bindVertexArray(null);
  }

  endShadow() {
    const gl = this.gl;
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ---- main pass ---------------------------------------------------------------------------------------------------

  begin(width: number, height: number, clear: Rgb, viewProj: Mat4, time: number) {
    const gl = this.gl;
    this.time = time;
    this.ensureTargets(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.post ? this.msFb : null);
    gl.viewport(0, 0, width, height);
    gl.clearColor(clear[0], clear[1], clear[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.viewProj = viewProj;
  }

  /** Uploads a static mesh once (rooms), keyed by name. */
  setStatic(key: string, data: Float32Array) {
    const gl = this.gl;
    const old = this.staticMeshes.get(key);
    const buffer = old?.buffer ?? gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.staticMeshes.set(key, { buffer, count: data.length / 11 });
  }

  drawStatic(key: string, light: Lighting) {
    const entry = this.staticMeshes.get(key);
    if (!entry || entry.count === 0) return;
    const gl = this.gl, p = this.mesh;
    gl.useProgram(p.prog);
    this.applyLighting(p, light);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.uniformMatrix4fv(p.u.uModel, false, this.identity);
    gl.uniform1f(p.u.uOutline, 0); gl.uniform1f(p.u.uOutlinePass, 0); gl.uniform1f(p.u.uRig, 0); gl.uniform4f(p.u.uFlash, 0, 0, 0, 0);
    gl.bindVertexArray(this.meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
    this.meshAttribs();
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLES, 0, entry.count);
    gl.bindVertexArray(null);
  }

  /**
   * Draws one rig: its boxes, ellipsoids and extruded polygons under `model`, with an inverted-hull outline first
   * (front faces culled, the hull pushed out by `outline` art pixels) so the rig keeps the sprites' dark outline.
   */
  drawRig(model: Mat4, boxes: Float32Array, spheres: Float32Array, mesh: Float32Array, light: Lighting, flash: [number, number, number, number], outline: number, outlineColor: Rgb) {
    const gl = this.gl;
    gl.enable(gl.CULL_FACE);
    for (const pass of outline > 0 ? [1, 0] : [0]) {
      gl.cullFace(pass ? gl.FRONT : gl.BACK);
      const p = this.inst;
      gl.useProgram(p.prog);
      this.applyLighting(p, light);
      gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
      gl.uniformMatrix4fv(p.u.uModel, false, model);
      gl.uniform1f(p.u.uOutline, pass ? outline : 0); gl.uniform1f(p.u.uOutlinePass, pass); gl.uniform3fv(p.u.uOutlineColor, outlineColor);
      gl.uniform4fv(p.u.uFlash, flash); gl.uniform1f(p.u.uRig, 1);
      for (const [vao, buf, data, count, mode] of [[this.cubeVao, this.instBuffers[0], boxes, this.cubeCount, 2], [this.sphereVao, this.instBuffers[1], spheres, this.sphereCount, 1]] as const) {
        const n = data.length / 12;
        if (n === 0) continue;
        gl.uniform1f(p.u.uOutlineMode, mode);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        gl.bindVertexArray(vao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, count, n);
      }
      // Extruded polygons get no hull: their flat sides would show it as stripes.
      if (mesh.length > 0 && !pass) {
        const m = this.mesh;
        gl.useProgram(m.prog);
        this.applyLighting(m, light);
        gl.uniformMatrix4fv(m.u.uViewProj, false, this.viewProj);
        gl.uniformMatrix4fv(m.u.uModel, false, model);
        gl.uniform1f(m.u.uOutline, 0); gl.uniform1f(m.u.uOutlinePass, 0); gl.uniform3fv(m.u.uOutlineColor, outlineColor);
        gl.uniform4fv(m.u.uFlash, flash); gl.uniform1f(m.u.uRig, 1);
        gl.bindVertexArray(this.meshVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.meshBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.DYNAMIC_DRAW);
        this.meshAttribs();
        gl.drawArrays(gl.TRIANGLES, 0, mesh.length / 11);
      }
    }
    gl.bindVertexArray(null);
    gl.disable(gl.CULL_FACE);
  }

  /** Additive glowing geometry (ribbons, beams, rings, domes): position, rgba, edge (0 centre, 1 rim) per vertex. */
  drawGlow(data: Float32Array, exposure: number, eye: Vec3, fogDensity: number) {
    if (data.length === 0) return;
    const gl = this.gl, p = this.glow;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.uniform1f(p.u.uExposure, exposure); gl.uniform3fv(p.u.uEye, eye); gl.uniform1f(p.u.uFogDensity, fogDensity);
    gl.bindVertexArray(this.glowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glowBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / 8);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  /** Camera-facing glowing sprites (mode 0, additive), dark blob shadows on the floor (1), glowing floor rings (2) or soft smoke (3). */
  drawSprites(sprites: Sprite[], right: Vec3, up: Vec3, floor: 0 | 1 | 2 | 3, exposure: number, eye: Vec3, fogDensity: number) {
    if (sprites.length === 0) return;
    const gl = this.gl, p = this.sprite;
    const n = Math.min(sprites.length, this.spriteData.length / 8);
    for (let i = 0; i < n; i++) {
      const s = sprites[i], o = i * 8;
      this.spriteData[o] = s.p[0]; this.spriteData[o + 1] = s.p[1]; this.spriteData[o + 2] = s.p[2]; this.spriteData[o + 3] = s.size;
      this.spriteData[o + 4] = s.color[0]; this.spriteData[o + 5] = s.color[1]; this.spriteData[o + 6] = s.color[2]; this.spriteData[o + 7] = s.alpha;
    }
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.uniform3fv(p.u.uRight, right); gl.uniform3fv(p.u.uUp, up); gl.uniform1f(p.u.uFloor, floor);
    gl.uniform1f(p.u.uExposure, exposure); gl.uniform3fv(p.u.uEye, eye); gl.uniform1f(p.u.uFogDensity, fogDensity);
    gl.bindVertexArray(this.spriteVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.spriteData.subarray(0, n * 8), gl.DYNAMIC_DRAW);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    if (floor === 1 || floor === 3) gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  /** Resolves the multisampled scene, blooms its bright parts and composites it onto the canvas. */
  end(tint: Rgb) {
    const gl = this.gl;
    if (!this.post || !this.sceneTarget || !this.bloomA || !this.bloomB || !this.bright || !this.blur || !this.composite) return;
    const { w, h } = this.size;
    gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msFb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.sceneTarget.fb);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.bindVertexArray(this.quadVao);
    const pass = (prog: Program, target: Target | null, input: WebGLTexture, setup?: () => void) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
      gl.viewport(0, 0, target ? target.w : w, target ? target.h : h);
      gl.useProgram(prog.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, input);
      gl.uniform1i(prog.u.uTex ?? prog.u.uScene, 0);
      setup?.();
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };
    const A = this.bloomA, B = this.bloomB;
    pass(this.bright, A, this.sceneTarget.tex);
    for (let i = 0; i < 2; i++) {
      const spread = 1 + i * 1.5;
      pass(this.blur, B, A.tex, () => gl.uniform2f(this.blur!.u.uStep, spread / A.w, 0));
      pass(this.blur, A, B.tex, () => gl.uniform2f(this.blur!.u.uStep, 0, spread / A.h));
    }
    pass(this.composite, null, this.sceneTarget.tex, () => {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, A.tex);
      gl.uniform1i(this.composite!.u.uBloom, 1);
      gl.uniform1f(this.composite!.u.uBloomStrength, 0.85);
      gl.uniform1f(this.composite!.u.uTime, this.time % 100);
      gl.uniform3fv(this.composite!.u.uTint, tint);
      gl.activeTexture(gl.TEXTURE0);
    });
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
  }
}
