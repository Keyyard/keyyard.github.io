import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  NormalBlending,
  Points,
  ShaderMaterial,
} from "three";

const vert = /* glsl */ `
attribute vec3 aColor;
attribute vec2 aSizeAlpha;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aSizeAlpha.y;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSizeAlpha.x * uScale / max(0.1, -mv.z);
}`;

// Square sprites on purpose: the world is made of cubes.
const frag = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(vColor, vAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * Fixed-capacity pooled point-sprite system. One draw call, no allocation after construction:
 * particles live in typed arrays, `spawn` takes the next free slot (or recycles the oldest).
 * Colour is HDR-capable (values > 1 bloom when the post-processing composer is on).
 */
export class ParticlePool {
  readonly points: Points;
  readonly capacity: number;
  readonly material: ShaderMaterial;

  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly col: Float32Array;
  private readonly sa: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly size0: Float32Array;
  private readonly size1: Float32Array;
  private readonly alpha0: Float32Array;
  private readonly grav: Float32Array;
  private readonly drag: Float32Array;
  private readonly geo: BufferGeometry;
  private readonly aPos: BufferAttribute;
  private readonly aCol: BufferAttribute;
  private readonly aSA: BufferAttribute;
  private cursor = 0;
  alive = 0;

  constructor(capacity: number, additive: boolean) {
    this.capacity = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.sa = new Float32Array(capacity * 2);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity).fill(1);
    this.size0 = new Float32Array(capacity);
    this.size1 = new Float32Array(capacity);
    this.alpha0 = new Float32Array(capacity);
    this.grav = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    this.geo = new BufferGeometry();
    this.aPos = new BufferAttribute(this.pos, 3);
    this.aCol = new BufferAttribute(this.col, 3);
    this.aSA = new BufferAttribute(this.sa, 2);
    this.aPos.setUsage(DynamicDrawUsage);
    this.aCol.setUsage(DynamicDrawUsage);
    this.aSA.setUsage(DynamicDrawUsage);
    this.geo.setAttribute("position", this.aPos);
    this.geo.setAttribute("aColor", this.aCol);
    this.geo.setAttribute("aSizeAlpha", this.aSA);
    this.material = new ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { uScale: { value: 600 } },
      transparent: true,
      depthWrite: false,
      blending: additive ? AdditiveBlending : NormalBlending,
      fog: false,
    });
    this.points = new Points(this.geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 20 : 15;
  }

  /** Pixels per world unit at depth 1: viewportHeightPx / (2 tan(fov/2)). */
  setScale(s: number) {
    this.material.uniforms.uScale.value = s;
  }

  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number,
    size0: number, size1: number,
    r: number, g: number, b: number,
    alpha: number,
    gravity = 0,
    drag = 0,
  ) {
    const i = this.cursor;
    this.cursor = (i + 1) % this.capacity;
    const i3 = i * 3;
    if (this.life[i] <= 0) this.alive++;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size0[i] = size0;
    this.size1[i] = size1;
    this.alpha0[i] = alpha;
    this.grav[i] = gravity;
    this.drag[i] = drag;
  }

  update(dt: number) {
    if (this.alive === 0) {
      this.points.visible = false;
      return;
    }
    this.points.visible = true;
    const n = this.capacity;
    const { pos, vel, sa, life, maxLife, size0, size1, alpha0, grav, drag } = this;
    let alive = 0;
    for (let i = 0; i < n; i++) {
      const l = life[i];
      if (l <= 0) continue;
      const nl = l - dt;
      const i3 = i * 3;
      if (nl <= 0) {
        life[i] = 0;
        sa[i * 2] = 0;
        sa[i * 2 + 1] = 0;
        continue;
      }
      life[i] = nl;
      alive++;
      const k = 1 - nl / maxLife[i]; // 0 -> 1 over the lifetime
      const dk = Math.max(0, 1 - drag[i] * dt);
      vel[i3] *= dk;
      vel[i3 + 1] = vel[i3 + 1] * dk + grav[i] * dt;
      vel[i3 + 2] *= dk;
      pos[i3] += vel[i3] * dt;
      pos[i3 + 1] += vel[i3 + 1] * dt;
      pos[i3 + 2] += vel[i3 + 2] * dt;
      sa[i * 2] = size0[i] + (size1[i] - size0[i]) * k;
      // quick fade-in, long fade-out
      const fade = k < 0.1 ? k * 10 : 1 - (k - 0.1) / 0.9;
      sa[i * 2 + 1] = alpha0[i] * fade;
    }
    this.alive = alive;
    this.aPos.needsUpdate = true;
    this.aCol.needsUpdate = true;
    this.aSA.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    this.material.dispose();
  }
}
