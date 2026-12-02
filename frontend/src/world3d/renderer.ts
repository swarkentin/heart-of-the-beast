// The WebGL2 renderer of the opt-in 3D view (ADR 0044). Hand-written and dependency-free: three small programs -
// instanced primitives (the rigs' boxes and ellipsoids), plain meshes (extruded polygons and the room) and
// camera-facing sprites (particles, glows, blob shadows) - with one shared lighting model: theme ambient, a key
// light, up to ten point lights (torches and effect flashes), a rim light and fog.
import type { Mat4, Vec3 } from "./math.ts";
import type { Rgb } from "./extrude.ts";

export const MAX_LIGHTS = 10;

const LIGHTING = `
uniform vec3 uSky, uGround, uKey, uKeyDir, uRim, uFog, uEye;
uniform float uFogNear, uFogFar, uExposure;
uniform int uLightCount;
uniform vec3 uLightPos[${MAX_LIGHTS}];
uniform vec3 uLightColor[${MAX_LIGHTS}];
vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
vec3 finish(vec3 col, vec3 wp) {
  float f = smoothstep(uFogNear, uFogFar, length(wp - uEye));
  col = mix(col, toLinear(uFog), f);
  col *= uExposure;
  col = col * (2.51 * col + 0.03) / (col * (2.43 * col + 0.59) + 0.14);
  return pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
}
vec3 shade(vec3 base, vec3 n, vec3 wp, float emit) {
  base = toLinear(base);
  if (emit > 0.5) return finish(base * 1.8 + 0.08, wp);
  vec3 col = base * mix(toLinear(uGround), toLinear(uSky), n.y * 0.5 + 0.5);
  col += base * toLinear(uKey) * max(dot(n, -uKeyDir), 0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    vec3 L = uLightPos[i] - wp;
    float d = length(L);
    col += base * uLightColor[i] * (max(dot(n, L / d), 0.0) * 0.85 + 0.15) / (1.0 + d * d * 0.22);
  }
  vec3 V = normalize(uEye - wp);
  col += toLinear(uRim) * pow(1.0 - max(dot(n, V), 0.0), 3.0) * 0.5;
  return finish(col, wp);
}`;

const INST_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 iCenter;
layout(location=3) in vec3 iSize;
layout(location=4) in float iRot;
layout(location=5) in vec3 iColor;
layout(location=6) in float iEmit;
uniform mat4 uModel, uViewProj;
uniform float uOutline, uOutlineMode;
out vec3 vWorld; out vec3 vNormal; out vec3 vColor; out float vEmit;
void main() {
  vec3 size = iSize + vec3(uOutline * uOutlineMode);
  vec3 p = aPos * size;
  float c = cos(iRot), s = sin(iRot);
  p = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z) + iCenter;
  vec3 n = aNormal / max(iSize, vec3(0.001));
  n = vec3(c * n.x - s * n.y, s * n.x + c * n.y, n.z);
  vec4 w = uModel * vec4(p, 1.0);
  vWorld = w.xyz; vNormal = normalize(mat3(uModel) * n); vColor = iColor; vEmit = iEmit;
  gl_Position = uViewProj * w;
}`;

const MESH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=3) in float aEmit;
uniform mat4 uModel, uViewProj;
uniform float uOutline;
out vec3 vWorld; out vec3 vNormal; out vec3 vColor; out float vEmit;
void main() {
  vec4 w = uModel * vec4(aPos + aNormal * uOutline, 1.0);
  vWorld = w.xyz; vNormal = normalize(mat3(uModel) * aNormal); vColor = aColor; vEmit = aEmit;
  gl_Position = uViewProj * w;
}`;

const SOLID_FS = `#version 300 es
precision highp float;
in vec3 vWorld; in vec3 vNormal; in vec3 vColor; in float vEmit;
uniform vec4 uFlash;
uniform vec3 uOutlineColor;
uniform float uOutlinePass, uPattern;
out vec4 outColor;
${LIGHTING}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  if (uOutlinePass > 0.5) { outColor = vec4(finish(toLinear(uOutlineColor), vWorld), 1.0); return; }
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 base = vColor;
  if (uPattern > 0.5 && uPattern < 1.5) {
    vec2 g = vWorld.xz / 1.25, cell = floor(g), f = fract(g);
    float grout = step(f.x, 0.05) + step(f.y, 0.05);
    base *= (0.86 + 0.22 * hash(cell)) * (grout > 0.0 ? 0.55 : 1.0);
  } else if (uPattern > 1.5) {
    float row = floor(vWorld.y / 0.55);
    float u = (vWorld.x + vWorld.z) / 1.1 + mod(row, 2.0) * 0.5;
    float grout = step(fract(u), 0.05) + step(fract(vWorld.y / 0.55), 0.08);
    base *= (0.85 + 0.2 * hash(vec2(floor(u), row))) * (grout > 0.0 ? 0.6 : 1.0);
  }
  vec3 col = shade(base, n, vWorld, vEmit);
  col = mix(col, uFlash.rgb, uFlash.a);
  outColor = vec4(col, 1.0);
}`;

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
  vec3 p = uFloor > 0.5 ? iPos + vec3(aCorner.x * iSize, 0.0, aCorner.y * iSize * 0.55) : iPos + (uRight * aCorner.x + uUp * aCorner.y) * iSize;
  vUv = aCorner; vColor = iColor; vWorld = p;
  gl_Position = uViewProj * vec4(p, 1.0);
}`;

const SPRITE_FS = `#version 300 es
precision highp float;
in vec2 vUv; in vec4 vColor; in vec3 vWorld;
uniform float uFloor, uExposure, uFogFar;
uniform vec3 uEye;
out vec4 outColor;
void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float fade = 1.0 - smoothstep(uFogFar * 0.7, uFogFar * 1.3, length(vWorld - uEye));
  if (uFloor > 0.5 && uFloor < 1.5) { outColor = vec4(0.0, 0.0, 0.0, vColor.a * (1.0 - r2) * (1.0 - r2)); return; }
  if (uFloor > 1.5) { float ring = smoothstep(0.55, 0.8, sqrt(r2)) * (1.0 - smoothstep(0.85, 1.0, sqrt(r2))); outColor = vec4(vColor.rgb * (ring + 0.25 * (1.0 - r2)) * vColor.a * uExposure, 0.0); return; }
  float soft = exp(-r2 * 3.2) + 0.6 * exp(-r2 * 18.0);
  outColor = vec4(vColor.rgb * soft * vColor.a * uExposure * fade, 0.0);
}`;

function sphere(segU = 12, segV = 8): Float32Array {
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
  sky: Rgb; ground: Rgb; key: Rgb; keyDir: Vec3; rim: Rgb; fog: Rgb; fogNear: number; fogFar: number; eye: Vec3; exposure: number;
  lights: { p: Vec3; color: Rgb; intensity: number }[];
};

export type Sprite = { p: Vec3; size: number; color: Rgb; alpha: number };

type Program = { prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private inst: Program;
  private mesh: Program;
  private sprite: Program;
  private cubeVao: WebGLVertexArrayObject;
  private sphereVao: WebGLVertexArrayObject;
  private meshVao: WebGLVertexArrayObject;
  private spriteVao: WebGLVertexArrayObject;
  private cubeCount: number;
  private sphereCount: number;
  private instBuffers: WebGLBuffer[];
  private meshBuffer: WebGLBuffer;
  private spriteBuffer: WebGLBuffer;
  private spriteData = new Float32Array(4096 * 8);
  private staticMeshes = new Map<string, { buffer: WebGLBuffer; count: number }>();
  viewProj: Mat4 = new Float32Array(16);

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;
    this.inst = this.program(INST_VS, SOLID_FS);
    this.mesh = this.program(MESH_VS, SOLID_FS);
    this.sprite = this.program(SPRITE_VS, SPRITE_FS);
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
    gl.bindVertexArray(null);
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
    const S = 44;
    const attr = (loc: number, size: number, offset: number) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, S, offset); gl.vertexAttribDivisor(loc, 1); };
    attr(2, 3, 0); attr(3, 3, 12); attr(4, 1, 24); attr(5, 3, 28); attr(6, 1, 40);
    gl.bindVertexArray(null);
    return vao;
  }

  private meshAttribs() {
    const gl = this.gl, S = 40;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, S, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, S, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, S, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, S, 36);
  }

  private applyLighting(p: Program, l: Lighting) {
    const gl = this.gl, u = p.u;
    gl.uniform3fv(u.uSky, l.sky); gl.uniform3fv(u.uGround, l.ground); gl.uniform3fv(u.uKey, l.key); gl.uniform3fv(u.uKeyDir, l.keyDir);
    gl.uniform3fv(u.uRim, l.rim); gl.uniform3fv(u.uFog, l.fog); gl.uniform3fv(u.uEye, l.eye);
    gl.uniform1f(u.uFogNear, l.fogNear); gl.uniform1f(u.uFogFar, l.fogFar); gl.uniform1f(u.uExposure, l.exposure);
    const n = Math.min(MAX_LIGHTS, l.lights.length), pos = new Float32Array(MAX_LIGHTS * 3), col = new Float32Array(MAX_LIGHTS * 3);
    for (let i = 0; i < n; i++) { const li = l.lights[i]; pos.set(li.p, i * 3); col.set([li.color[0] * li.intensity, li.color[1] * li.intensity, li.color[2] * li.intensity], i * 3); }
    gl.uniform1i(u.uLightCount, n); gl.uniform3fv(u.uLightPos, pos); gl.uniform3fv(u.uLightColor, col);
  }

  begin(width: number, height: number, clear: Rgb, viewProj: Mat4) {
    const gl = this.gl;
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
    this.staticMeshes.set(key, { buffer, count: data.length / 10 });
  }

  drawStatic(key: string, light: Lighting, pattern: number) {
    const entry = this.staticMeshes.get(key);
    if (!entry || entry.count === 0) return;
    const gl = this.gl, p = this.mesh;
    gl.useProgram(p.prog);
    this.applyLighting(p, light);
    gl.uniformMatrix4fv(p.u.uViewProj, false, this.viewProj);
    gl.uniformMatrix4fv(p.u.uModel, false, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
    gl.uniform1f(p.u.uOutline, 0); gl.uniform1f(p.u.uOutlinePass, 0); gl.uniform1f(p.u.uPattern, pattern); gl.uniform4f(p.u.uFlash, 0, 0, 0, 0);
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
      gl.uniform4fv(p.u.uFlash, flash); gl.uniform1f(p.u.uPattern, 0);
      for (const [vao, buf, data, count, mode] of [[this.cubeVao, this.instBuffers[0], boxes, this.cubeCount, 2], [this.sphereVao, this.instBuffers[1], spheres, this.sphereCount, 1]] as const) {
        const n = data.length / 11;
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
        gl.uniform1f(m.u.uOutline, pass ? outline : 0); gl.uniform1f(m.u.uOutlinePass, pass); gl.uniform3fv(m.u.uOutlineColor, outlineColor);
        gl.uniform4fv(m.u.uFlash, flash); gl.uniform1f(m.u.uPattern, 0);
        gl.bindVertexArray(this.meshVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.meshBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.DYNAMIC_DRAW);
        this.meshAttribs();
        gl.drawArrays(gl.TRIANGLES, 0, mesh.length / 10);
      }
    }
    gl.bindVertexArray(null);
    gl.disable(gl.CULL_FACE);
  }

  /** Camera-facing glowing sprites (mode 0, additive), dark blob shadows on the floor (1) or glowing floor rings (2). */
  drawSprites(sprites: Sprite[], right: Vec3, up: Vec3, floor: 0 | 1 | 2, exposure: number, eye: Vec3, fogFar: number) {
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
    gl.uniform1f(p.u.uExposure, exposure); gl.uniform3fv(p.u.uEye, eye); gl.uniform1f(p.u.uFogFar, fogFar);
    gl.bindVertexArray(this.spriteVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.spriteData.subarray(0, n * 8), gl.DYNAMIC_DRAW);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    if (floor === 1) gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }
}
