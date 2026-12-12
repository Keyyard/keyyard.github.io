import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Bloom, EffectComposer, SMAA, ToneMapping, Vignette } from "@react-three/postprocessing";
import { BlendFunction, Effect, ToneMappingMode, type BloomEffect } from "postprocessing";
import { Color, Uniform } from "three";
import { clamp, game, lerp, smoothstep } from "../core";
import { getSkyPalette } from "../env";

const gradeFrag = /* glsl */ `
uniform vec3 uTint;
uniform float uSat;
uniform vec3 uLift;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = inputColor.rgb * uTint + uLift * (1.0 - clamp(inputColor.rgb, 0.0, 1.0));
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  outputColor = vec4(mix(vec3(l), c, uSat), inputColor.a);
}`;

/**
 * Time-of-day colour grade: warm tint + a touch of saturation at dawn/dusk, cool desaturated
 * moonlight with lifted blue shadows at night, practically neutral at noon so the voxel palette
 * stays faithful.
 */
class GradeEffect extends Effect {
  constructor() {
    super("GradeEffect", gradeFrag, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, Uniform>([
        ["uTint", new Uniform(new Color(1, 1, 1))],
        ["uSat", new Uniform(1)],
        ["uLift", new Uniform(new Color(0, 0, 0))],
      ]),
    });
  }
}

const WARM = new Color(1.06, 0.96, 0.87);
const COOL = new Color(0.86, 0.93, 1.1);
const NOON = new Color(1.0, 1.0, 0.99);
const tmp = new Color();

/**
 * Post-processing for quality "high": bloom (lamps, flames, sun, emissive blocks), time-of-day
 * grade, vignette, neutral tone mapping (Khronos PBR Neutral keeps base colours faithful),
 * SMAA (the canvas runs without MSAA). Mount only when quality is high; on "low" the scene is
 * rendered directly by R3F.
 */
export default function PostFX() {
  const grade = useMemo(() => new GradeEffect(), []);
  // the wrapper types its ref as the constructor; the instance is what we get at runtime
  const bloom = useRef<typeof BloomEffect>(null);

  useEffect(() => () => grade.dispose(), [grade]);

  useFrame(() => {
    const p = getSkyPalette(game.timeOfDay);
    const sunI = p.sunIntensity;
    // 0 = full day, 1 = night
    const night = 1 - smoothstep(0.0, 0.7, sunI);
    // peaks around dawn/dusk (palette sun strength ~0.6)
    const twilight = clamp(1 - Math.abs(sunI - 0.6) / 0.6, 0, 1) * (1 - night * 0.5);
    tmp.copy(NOON).lerp(WARM, twilight).lerp(COOL, night);
    (grade.uniforms.get("uTint")!.value as Color).copy(tmp);
    grade.uniforms.get("uSat")!.value = lerp(1.08, 0.82, night) + twilight * 0.1;
    (grade.uniforms.get("uLift")!.value as Color).setRGB(0.012 * night, 0.018 * night, 0.05 * night);
    const b = bloom.current as unknown as BloomEffect | null;
    if (b) {
      // lit daytime surfaces stay below the threshold; at night everything is dim, so lamps pop
      b.luminanceMaterial.threshold = lerp(0.95, 0.45, night);
      b.intensity = lerp(0.55, 0.95, night);
    }
  });

  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <Bloom
        ref={bloom}
        mipmapBlur
        luminanceThreshold={0.95}
        luminanceSmoothing={0.25}
        intensity={0.6}
        radius={0.72}
      />
      <primitive object={grade} />
      <Vignette offset={0.32} darkness={0.5} eskil={false} blendFunction={BlendFunction.NORMAL} />
      <ToneMapping mode={ToneMappingMode.NEUTRAL} />
      <SMAA />
    </EffectComposer>
  );
}
