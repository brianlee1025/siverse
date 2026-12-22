import { BackSide, Color, MeshStandardMaterial, ShaderMaterial, Vector3, type Texture } from "three";
import { pbrMaps, pbrMaterial } from "../scene/pbr";
import { NOISE_GLSL } from "./props";

// The city's materials. A building is one box: its bricks, windows, shopfronts, ledges and stains are worked out per
// pixel from the box's own size, as physically based surfaces (colour, roughness, a surface slope), so a 200 m tower
// costs the same 12 triangles as a crate. The road, the river and the sky are here too.

export type CityUniforms = ReturnType<typeof cityUniforms>;
export function cityUniforms() {
  return {
    uLit: { value: 0 }, // share of windows with a light on
    uDim: { value: 1 },
    uPaveTint: { value: new Color("#ffffff") },
    uPave: { value: null as Texture | null },
    uCutOn: { value: 0 },
    uCutCam: { value: new Vector3() },
    uCutR: { value: 22 },
    // What glass and water mirror: the same colours as the sky dome.
    uTop: { value: new Color() },
    uHorizon: { value: new Color() },
    uTime: { value: 0 },
  };
}

const SKY_MIRROR = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uHorizon;
/** The sky as seen in a flat mirror facing n, from the camera's side. Low down it shows the street's shade. */
vec3 skyMirror(vec3 at, vec3 n) {
  vec3 r = reflect(normalize(at - cameraPosition), n);
  vec3 c = mix(uHorizon, uTop, smoothstep(0.0, 0.55, r.y));
  return mix(uHorizon * 0.32, c, smoothstep(-0.18, 0.06, r.y));
}
float fresnel(vec3 at, vec3 n, float base) {
  float c = clamp(dot(normalize(cameraPosition - at), n), 0.0, 1.0);
  return base + (1.0 - base) * pow(1.0 - c, 5.0);
}
`;

const VERT_HEAD = /* glsl */ `
attribute vec4 aCity;
flat varying vec4 vCity;
varying vec3 vCityLocal;
flat varying vec3 vCitySize;
flat varying vec3 vCityN;
varying vec3 vCityWorld;
`;
const VERT_BODY = /* glsl */ `
vCity = aCity;
vec3 cSz = vec3(1.0);
vec4 cW = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  cSz = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  cW = instanceMatrix * cW;
#endif
vCitySize = cSz;
vCityLocal = (position + 0.5) * cSz;
vCityN = normal;
vCityWorld = (modelMatrix * cW).xyz;
`;
const FRAG_HEAD = /* glsl */ `
uniform float uLit;
uniform float uDim;
uniform vec3 uPaveTint;
uniform sampler2D uPave;
uniform float uCutOn;
uniform vec3 uCutCam;
uniform float uCutR;
// flat: per-instance values must not be interpolated. Interpolating a "constant" jitters it by an ulp per pixel,
// and the window hash turns that into speckles (seen in the city round's first captures).
flat varying vec4 vCity;
varying vec3 vCityLocal;
flat varying vec3 vCitySize;
flat varying vec3 vCityN;
varying vec3 vCityWorld;
${NOISE_GLSL}
${SKY_MIRROR}
float cityHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float cityRect(vec2 f, vec2 halfSize, vec2 aa) {
  vec2 d = abs(f - 0.5) - halfSize;
  vec2 m = 1.0 - smoothstep(-aa, aa, d);
  return m.x * m.y;
}
/** Courses of blocks (metres). x: joint 0–1, y: a random number per block, zw: how the block's edges slope. */
vec4 courses(vec2 uv, vec2 size, float joint) {
  vec2 g = uv / size;
  float row = floor(g.y);
  g.x += mod(row, 2.0) * 0.5;
  vec2 f = fract(g) - 0.5;
  vec2 e = (0.5 - abs(f)) * size; // metres to the nearest edges
  vec2 near = 1.0 - smoothstep(vec2(joint * 0.5), vec2(joint * 1.6), e);
  return vec4(max(near.x, near.y), cityHash(vec2(floor(g.x), row) + 0.5), near * sign(f));
}
`;
// Outside view only: buildings right in front of the camera dissolve (dithered), so it's never stuck behind a wall
// when it moves between the towers. Nothing else is cut: the office's beam (Beacon) shows where it is.
const FRAG_CUT = /* glsl */ `
if (uCutOn > 0.5 && vCity.x > 1.5 && vCity.x < 7.5) {
  float cutD = length(vCityWorld - uCutCam);
  if (clamp((cutD - uCutR) / 14.0, 0.0, 1.0) < cityHash(floor(gl_FragCoord.xy))) discard;
}
`;
// Every detail fades to its average colour once it is smaller than a pixel (no moiré far away).
const FRAG_FACADE = /* glsl */ `
{
  float cStyle = vCity.x;
  vec3 cN = vCityN;
  bool cX = abs(cN.x) > 0.5;
  bool cUpward = cN.y > 0.5;
  vec3 cT = cX ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 cB = abs(cN.y) > 0.5 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec2 cM = vec2(dot(vCityWorld, cT), dot(vCityWorld, cB)); // metres along the face
  float cPix = max(length(fwidth(cM)), 0.0001); // metres per pixel
  float cFineOn = 1.0 - smoothstep(0.012, 0.05, cPix);
  float cMidOn = 1.0 - smoothstep(0.06, 0.3, cPix);
  float cBroad = gNoise(vCityWorld * 0.31);
  float cGrit = mix(0.5, gNoise(vCityWorld * 21.0), cFineOn);
  vec2 cSlope = vec2(0.0);
  float cRough = 0.85;
  float cMetal = 0.0;
  if (cStyle > 0.5 && cStyle < 1.5) {
    // Pavement: the same slabs as the office's own sidewalk.
    if (cUpward) {
      diffuseColor.rgb = texture2D(uPave, vCityWorld.xz / 3.0).rgb * diffuseColor.rgb * 1.12;
      vec2 cF = abs(fract(vCityWorld.xz / 1.5) - 0.5);
      vec2 cE = smoothstep(vec2(0.478), vec2(0.496), cF) * cMidOn;
      cSlope = cE * sign(fract(vCityWorld.xz / 1.5) - 0.5) * 0.5;
      cRough = 0.72 + 0.2 * cGrit;
    }
    diffuseColor.rgb *= uPaveTint * (0.84 + 0.22 * cBroad);
  } else if (cStyle > 7.5) {
    // Lawn: blades, clumps and faint mowing stripes.
    float cBlade = mix(0.5, gNoise(vCityWorld * vec3(38.0, 1.0, 38.0)), cFineOn);
    float cClump = gNoise(vCityWorld * 1.3);
    float cMow = 0.5 + 0.5 * sin(vCityWorld.x * 1.9);
    diffuseColor.rgb *= (0.62 + 0.4 * cBlade + 0.25 * cClump) * mix(0.95, 1.05, smoothstep(0.3, 0.7, cMow)) * mix(vec3(1.0), vec3(1.16, 1.04, 0.7), cBroad * 0.5) * uDim;
    cSlope = (vec2(cBlade, gNoise(vCityWorld * vec3(38.0, 1.0, 38.0) + 7.0)) - 0.5) * 0.9 * cFineOn;
    cRough = 0.95;
  } else if (cStyle > 1.5 && cStyle < 6.5) {
    vec3 cWall = diffuseColor.rgb;
    float cSeed = floor(vCity.w * 997.0 + 0.5) / 997.0;
    if (cUpward) {
      // A flat roof: gravel and tar seams inside a pale coping.
      vec2 cIn = min(vCityLocal.xz, vCitySize.xz - vCityLocal.xz);
      float cEdge = min(cIn.x, cIn.y);
      float cStone = mix(0.5, gNoise(vCityWorld * 17.0), cFineOn);
      float cSeam = (1.0 - smoothstep(0.02, 0.07, abs(fract(vCityWorld.x / 3.0) - 0.5) * 3.0)) * cMidOn;
      vec3 cGravel = mix(vec3(0.17, 0.165, 0.16), cWall * 0.45, 0.35) * (0.7 + 0.6 * cStone) * (0.8 + 0.4 * cBroad) * (1.0 - 0.4 * cSeam);
      cGravel *= 0.6 + 0.4 * smoothstep(0.35, 1.6, cEdge);
      diffuseColor.rgb = mix(cWall * 0.9, cGravel, smoothstep(0.32, 0.36, cEdge)) * uDim;
      cRough = 0.95;
    } else if (cN.y > -0.5) {
      float cFloorH = max(vCity.y, 0.5);
      float cBay = max(vCity.z, 0.5);
      float cU = cX ? vCityLocal.z : vCityLocal.x;
      float cSU = max(cX ? vCitySize.z : vCitySize.x, 0.01);
      float cY = vCityWorld.y;
      float cNb = max(1.0, floor(cSU / cBay + 0.5)); // whole bays, so no window is cut at a corner
      vec2 cCell = vec2(cU / cSU * cNb, (cY - 4.2) / cFloorH);
      // Never a zero-width smoothstep (undefined in GLSL: some drivers return NaN, which shows as speckles).
      vec2 cAA = max(fwidth(cCell) * 0.75, vec2(0.002));
      float cNs = max(1.0, floor(cSU / (cBay * 1.7) + 0.5));
      vec2 cShop = vec2(cU / cSU * cNs, (cY - 0.45) / 2.9);
      vec2 cShopAA = max(fwidth(cShop) * 0.75, vec2(0.002));
      vec2 cHalf = cStyle < 2.5 ? vec2(0.22, 0.27) : cStyle < 3.5 ? vec2(0.25, 0.3) : cStyle < 4.5 ? vec2(0.465, 0.42) : cStyle < 5.5 ? vec2(0.48, 0.24) : vec2(0.19, 0.36);
      bool cGlassy = cStyle > 3.5 && cStyle < 4.5;
      float cFromTop = vCitySize.y - vCityLocal.y;
      float cTop = step(0.9, cFromTop);
      bool cStreet = cY < 4.2 && cY - vCityLocal.y < 0.5;
      float cFar = cStreet ? 0.0 : clamp(max(cAA.x, cAA.y) * 3.0 - 0.6, 0.0, 1.0);

      // ---- The wall: brick, stone blocks or metal panels, weathered.
      float cStreak = gNoise(vec3(cM.x * 1.7, cY * 0.09, cSeed * 40.0));
      vec3 cSkin = cWall;
      if (cStyle < 2.5) {
        cSkin = mix(cSkin, vec3(dot(cSkin, vec3(0.3, 0.6, 0.1))), 0.22);
        vec4 cBrick = courses(cM, vec2(0.23, 0.078), 0.012);
        cSkin *= mix(1.0, 0.72 + 0.52 * cBrick.y, cFineOn);
        cSkin = mix(cSkin, vec3(0.55, 0.52, 0.47) * 0.8, cBrick.x * 0.75 * cFineOn);
        cSlope += cBrick.zw * 0.55 * cFineOn;
        cRough = 0.8 + 0.15 * cGrit;
      } else if (cGlassy) {
        cSkin *= 0.55;
        cRough = 0.35;
        cMetal = 0.6;
      } else {
        vec2 cSize = cStyle < 3.5 ? vec2(1.25, 0.6) : vec2(cSU / cNb, cFloorH);
        vec4 cBlock = courses(vec2(cU, cY - 4.2), cSize, 0.022);
        cSkin *= mix(1.0, (0.9 + 0.2 * cBlock.y) * (1.0 - 0.4 * cBlock.x), cMidOn);
        cSlope += cBlock.zw * 0.35 * cMidOn;
        cRough = cStyle < 3.5 ? 0.74 + 0.2 * cGrit : 0.6 + 0.2 * cGrit;
      }
      cSkin *= (0.9 + 0.2 * cGrit) * (0.8 + 0.3 * cBroad) * (0.8 + 0.25 * cStreak);

      // ---- Windows (or the shopfronts at street level).
      vec2 cId;
      vec2 cW01; // −1…1 across the opening
      vec2 cWM; // its size in metres
      float cMask;
      float cLit;
      if (cStreet) {
        cId = vec2(floor(cShop.x), -7.0);
        cW01 = vec2((fract(cShop.x) - 0.5) / 0.44, clamp(cShop.y, 0.0, 1.0) * 2.0 - 1.0);
        cWM = vec2(0.88 * cSU / cNs, 2.9);
        cMask = cityRect(vec2(fract(cShop.x), clamp(cShop.y, 0.0, 1.0)), vec2(0.44, 0.5), cShopAA) * step(0.0, cShop.y) * step(cShop.y, 1.0);
        cLit = step(cityHash(cId + cSeed * 17.0 + (cX ? 3.1 : 7.7)), 0.8) * step(0.01, uLit);
      } else {
        cId = floor(cCell);
        cW01 = (fract(cCell) - 0.5) / cHalf;
        cWM = 2.0 * cHalf * vec2(cSU / cNb, cFloorH);
        cMask = cityRect(fract(cCell), cHalf, cAA) * cTop * step(0.0, cCell.y);
        cMask = mix(cMask, 4.0 * cHalf.x * cHalf.y * cTop, cFar);
        float cFloorOn = cityHash(vec2(cId.y + 0.5, cSeed * 31.0 + 1.7)); // whole floors more often than not
        float cH = cityHash(cId + vec2(cSeed * 13.0, cX ? 5.0 : 11.0));
        cLit = mix(step(cH, uLit * (0.4 + 1.2 * cFloorOn)), uLit, cFar);
      }
      float cPick = cityHash(cId + cSeed * 5.0 + (cX ? 0.3 : 0.7));
      vec2 cE = (1.0 - abs(cW01)) * cWM * 0.5; // metres in from the opening's edges
      float cBar = cGlassy ? 0.035 : 0.055;
      float cSoft = max(cPix, 0.004);
      float cFrame = 1.0 - smoothstep(cBar, cBar + cSoft, min(cE.x, cE.y));
      float cMull = 1.0 - smoothstep(cBar * 0.5, cBar * 0.5 + cSoft, abs(cW01.x) * cWM.x * 0.5);
      float cRail = 1.0 - smoothstep(cBar * 0.5, cBar * 0.5 + cSoft, abs(cW01.y - (cStreet ? 0.55 : 0.05)) * cWM.y * 0.5);
      if (cGlassy) cRail = 0.0;
      cFrame = max(cFrame, max(cMull, cRail)) * cMidOn * (1.0 - cFar);
      // Set back in the wall: shaded by the head and one side.
      float cDepth = cGlassy ? 0.0 : 1.0 - cFar;
      float cShade = 1.0 - cDepth * 0.55 * max(1.0 - smoothstep(0.0, 0.32, (1.0 - cW01.y) * cWM.y * 0.5), 0.7 * (1.0 - smoothstep(0.0, 0.18, (1.0 + cW01.x) * cWM.x * 0.5)));
      // A blind pulled part of the way down behind most panes.
      float cBlind = cGlassy || cStreet ? 0.0 : smoothstep(0.0, 0.03, cW01.y * 0.5 + 0.5 - (1.0 - 0.75 * cPick * step(0.35, cityHash(cId + 9.0)))) * (1.0 - cFar);
      // Each pane leans its own way, so a tower's reflections break up.
      vec3 cLean = normalize(cN + (cT * (cPick - 0.5) + cB * (cityHash(cId + 3.7) - 0.5)) * 0.05 * (1.0 - cFar));
      vec3 cSky = skyMirror(vCityWorld, cLean);
      float cFres = fresnel(vCityWorld, cN, cGlassy ? 0.42 : 0.2);
      vec3 cPane = cGlassy ? cWall * 0.12 : vec3(0.02, 0.024, 0.03);
      cPane = mix(cPane, vec3(0.34, 0.31, 0.26), cBlind * 0.8) * cShade;
      vec3 cFrameC = cStyle < 2.5 ? vec3(0.62, 0.59, 0.53) : vec3(0.1, 0.105, 0.115);
      if (cStreet) cFrameC = mix(vec3(0.05, 0.055, 0.06), vec3(0.1, 0.17, 0.14), step(0.6, cPick));

      // ---- Trim: sills and lintels, the ledge over the shops, a coping, the shops' signboards.
      vec3 cTrim = mix(cWall, vec3(0.6, 0.56, 0.5), 0.65);
      if (!cStreet && !cGlassy && cStyle < 3.5) {
        float cV = (fract(cCell.y) - 0.5) * cFloorH;
        float cHM = cHalf.y * cFloorH;
        float cAcross = step(abs(fract(cCell.x) - 0.5) * cSU / cNb, cHalf.x * cSU / cNb + 0.12);
        float cSill = step(-cHM - 0.13, cV) * step(cV, -cHM) * cAcross;
        float cHead = step(cHM, cV) * step(cV, cHM + 0.2) * cAcross;
        float cOn = cTop * step(0.0, cCell.y) * cMidOn;
        cSkin = mix(cSkin, cTrim, max(cSill, cHead) * cOn);
        cSkin *= 1.0 - 0.45 * cOn * cAcross * (1.0 - smoothstep(0.0, 0.16, abs(cV + cHM + 0.2))); // shade under the sill
      }
      float cLedge = step(4.0, cY) * step(cY, 4.25) * step(cY - vCityLocal.y, 0.5);
      cSkin = mix(cSkin, cTrim, cLedge);
      cSkin *= 1.0 - 0.5 * (1.0 - smoothstep(0.0, 0.3, abs(cY - 3.92))) * step(cY, 4.0) * step(cY - vCityLocal.y, 0.5);
      cSkin = mix(cSkin, cTrim, step(cFromTop, 0.22));
      cSkin *= 1.0 - 0.4 * (1.0 - smoothstep(0.22, 0.6, cFromTop)) * step(0.22, cFromTop);
      vec3 cBoardC = vec3(0.0);
      if (cStreet && cY > 3.38 && cY < 3.96 && !cGlassy) {
        float cBoard = step(abs(fract(cShop.x) - 0.5), 0.45);
        cBoardC = cPick < 0.2 ? vec3(0.32, 0.05, 0.04) : cPick < 0.4 ? vec3(0.03, 0.13, 0.09) : cPick < 0.6 ? vec3(0.04, 0.08, 0.2) : cPick < 0.8 ? vec3(0.42, 0.27, 0.07) : vec3(0.05, 0.05, 0.055);
        cSkin = mix(cSkin, cBoardC, cBoard);
        cRough = mix(cRough, 0.35, cBoard);
        cBoardC *= cBoard * cLit * 1.6;
      }
      // Dirt from the street, and the shade at the wall's foot.
      if (cY - vCityLocal.y < 0.5) cSkin *= 0.55 + 0.45 * smoothstep(0.0, 1.6, cY + 0.4 * cBroad);

      vec3 cInside = mix(cPane, cFrameC * cShade, cFrame);
      float cGlass = cMask * (1.0 - cFrame);
      diffuseColor.rgb = mix(cSkin, cInside, cMask) * uDim;
      cSlope *= 1.0 - cMask;
      cRough = mix(cRough, mix(0.22, 0.5, max(cFrame, cBlind * 0.6)), cMask);
      cMetal = mix(cMetal, 0.0, cMask);
      // Lit rooms: warm or cool, brighter up at the ceiling, dimmer through a blind.
      vec3 cWarm = mix(vec3(1.0, 0.56, 0.22), vec3(0.62, 0.74, 0.95), step(0.74, cityHash(cId + cSeed)));
      float cGlow = (0.35 + 0.75 * cPick) * (0.7 + 0.4 * cW01.y) * mix(1.0, 0.6, cBlind);
      cGlow = mix(cGlow, 0.7, cFar) * (cStreet ? 1.35 : 1.0);
      totalEmissiveRadiance += cWarm * cLit * cGlass * cGlow + cBoardC * cWarm;
      totalEmissiveRadiance += cSky * cFres * cGlass * cShade * (1.0 - 0.5 * cBlind);
    }
  } else {
    // Plain parts and roof housings: grain, stains, panel seams on the big ones.
    diffuseColor.rgb *= (0.86 + 0.26 * cGrit * cFineOn + 0.13 * (1.0 - cFineOn)) * (0.78 + 0.34 * cBroad) * uDim;
    if (cStyle > 6.5 && abs(cN.y) < 0.5) {
      vec4 cPanel = courses(cM, vec2(2.4, 1.2), 0.02);
      diffuseColor.rgb *= 1.0 - 0.35 * cPanel.x * cMidOn;
      cSlope = cPanel.zw * 0.3 * cMidOn;
    }
    cRough = 0.7 + 0.25 * cGrit;
  }
  cSlope += (vec2(gNoise(vCityWorld * 23.0), gNoise(vCityWorld * 23.0 + 5.0)) - 0.5) * 0.12 * cFineOn * step(0.4, cRough);
  roughnessFactor = clamp(cRough, 0.05, 1.0);
  metalnessFactor = cMetal;
  normal = normalize((viewMatrix * vec4(normalize(cN + cT * cSlope.x + cB * cSlope.y), 0.0)).xyz);
}
`;

/** The buildings, slabs, curbs and lawns: a MeshStandardMaterial that knows the box it's drawing. */
export function cityMaterial(U: CityUniforms): MeshStandardMaterial {
  U.uPave.value = pbrMaps("pavers").map;
  const m = new MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERT_HEAD}`)
      .replace("#include <project_vertex>", `#include <project_vertex>\n${VERT_BODY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAG_HEAD}`)
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>\n${FRAG_CUT}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${FRAG_FACADE}`);
  };
  m.customProgramCacheKey = () => "siverse-city-3";
  return m;
}

/** Adds world-space detail to a standard material: `body` runs before the lights, with `gAt` in metres. */
function onGround(m: MeshStandardMaterial, key: string, body: string, U?: Partial<CityUniforms>): MeshStandardMaterial {
  m.onBeforeCompile = (shader) => {
    if (U) Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vGround;").replace(
      "#include <project_vertex>",
      /* glsl */ `#include <project_vertex>
      vec4 gW = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        gW = instanceMatrix * gW;
      #endif
      vGround = (modelMatrix * gW).xyz;`,
    );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vGround;\nuniform float uTime;\n${NOISE_GLSL}\n${U ? SKY_MIRROR : ""}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n{\n  vec3 gAt = vGround;\n  float gPix = length(fwidth(gAt.xz));\n${body}\n}`);
  };
  m.customProgramCacheKey = () => `siverse-ground-${key}`;
  return m;
}

/** The road: asphalt with patches, cracks, oil and polished wheel tracks. Texture coordinates are in metres. */
export function roadMaterial(): MeshStandardMaterial {
  const m = pbrMaterial("asphalt");
  m.polygonOffset = true;
  m.polygonOffsetFactor = m.polygonOffsetUnits = -1;
  return onGround(
    m,
    "road",
    /* glsl */ `
  float wide = gNoise(vec3(gAt.xz * 0.045, 1.0));
  float mid = gNoise(vec3(gAt.xz * 0.23, 5.0));
  float crackOn = 1.0 - smoothstep(0.03, 0.12, gPix);
  float line = abs(gNoise(vec3(gAt.xz * 0.27, 9.0)) + 0.16 * gNoise(vec3(gAt.xz * 3.1, 3.0)) + 0.05 * gNoise(vec3(gAt.xz * 11.0, 6.0)) - 0.6);
  float crack = (1.0 - smoothstep(0.001, 0.005, line)) * smoothstep(0.62, 0.74, wide) * crackOn;
  diffuseColor.rgb *= (0.9 + 0.16 * wide) * (0.95 + 0.1 * mid) * (1.0 - 0.55 * crack);
  roughnessFactor = clamp(roughnessFactor * (0.92 + 0.12 * mid), 0.3, 1.0);`,
  );
}

/** Lane lines and crosswalks: thick paint, worn through where the wheels run. */
export function paintMaterial(): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: "#ffffff", roughness: 0.62, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  return onGround(
    m,
    "paint",
    /* glsl */ `
  float near = 1.0 - smoothstep(0.02, 0.09, gPix);
  float worn = gNoise(vec3(gAt.xz * 1.1, 2.0)) * 0.6 + gNoise(vec3(gAt.xz * 13.0, 4.0)) * 0.4;
  float gone = mix(0.16, smoothstep(0.52, 0.72, worn), near);
  diffuseColor.rgb *= mix(vec3(0.86), vec3(0.17), gone);
  roughnessFactor = mix(0.55, 0.92, gone);`,
  );
}

/** The river: small waves that mirror the sky. */
export function waterMaterial(U: CityUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: "#4d7591", roughness: 0.16, metalness: 0 });
  return onGround(
    m,
    "water",
    /* glsl */ `
  float near = 1.0 - smoothstep(0.4, 5.0, gPix);
  vec2 p = gAt.xz;
  float e = 0.35;
  #define WAVE(q) (gNoise(vec3((q) * 0.35 + uTime * 0.12, uTime * 0.25)) + 0.45 * gNoise(vec3((q) * 1.2 - uTime * 0.2, uTime * 0.4 + 3.0)))
  float h0 = WAVE(p);
  vec2 slope = vec2(WAVE(p + vec2(e, 0.0)) - h0, WAVE(p + vec2(0.0, e)) - h0) / e;
  vec3 n = normalize(vec3(-slope.x * 0.42 * near, 1.0, -slope.y * 0.42 * near));
  normal = normalize((viewMatrix * vec4(n, 0.0)).xyz);
  diffuseColor.rgb *= 0.35;
  totalEmissiveRadiance += skyMirror(gAt, n) * fresnel(gAt, n, 0.06) * 0.85;
  roughnessFactor = mix(0.45, 0.16, near);`,
    { uTop: U.uTop, uHorizon: U.uHorizon, uTime: U.uTime },
  );
}

/** The sky dome: a gradient down to the fog's colour, the sun (or moon) with its glow, drifting clouds, stars. */
export function skyMaterial(U: CityUniforms) {
  return new ShaderMaterial({
    uniforms: {
      uTop: U.uTop,
      uHorizon: U.uHorizon,
      uTime: U.uTime,
      uSunDir: { value: new Vector3(0, 1, 0) },
      uSun: { value: new Color() },
      uDisc: { value: 1 }, // the disc's size; its brightness makes it bloom
      uCloud: { value: new Color() },
      uCover: { value: 0 },
      uStars: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = vec4(p.xy, p.w * 0.99999, p.w);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSun;
      uniform vec3 uCloud;
      uniform float uDisc;
      uniform float uCover;
      uniform float uStars;
      uniform float uTime;
      varying vec3 vDir;
      ${NOISE_GLSL}
      float puff(vec2 p) {
        float n = 0.0;
        float a = 0.5;
        for (int i = 0; i < 5; i++) {
          n += a * gNoise(vec3(p, 1.0 + float(i) * 7.0));
          p = p * 2.05 + 3.1;
          a *= 0.5;
        }
        return n;
      }
      void main() {
        vec3 d = normalize(vDir);
        vec3 c = mix(uHorizon, uTop, smoothstep(0.0, 0.55, d.y));
        float s = max(dot(d, uSunDir), 0.0);
        float up = smoothstep(-0.02, 0.08, d.y);
        c += uSun * (0.1 * pow(s, 6.0) + 0.35 * pow(s, 90.0)) * up;
        if (uStars > 0.0 && d.y > 0.0) {
          vec3 g = d * 170.0;
          vec3 cell = floor(g);
          float on = step(0.9965, gHash(cell + 0.5));
          float r = length(fract(g) - 0.5);
          c += vec3(0.8, 0.87, 1.0) * on * (1.0 - smoothstep(0.08, 0.4, r)) * (0.4 + gHash(cell + 9.0)) * uStars * smoothstep(0.03, 0.3, d.y);
        }
        c += uSun * 5.0 * smoothstep(1.0 - 0.0004 * uDisc, 1.0 - 0.00028 * uDisc, s);
        if (d.y > 0.015) {
          vec2 p = d.xz / (d.y + 0.16) * 1.15 + vec2(uTime * 0.004, 0.0);
          float n = puff(p);
          float thick = smoothstep(0.5, 0.78, n) * uCover * smoothstep(0.015, 0.22, d.y);
          float lit = clamp(0.62 + 1.6 * (n - puff(p + uSunDir.xz * 0.12)), 0.35, 1.1);
          c = mix(c, uCloud * lit + uSun * 0.2 * pow(s, 10.0), thick);
        }
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: BackSide,
    depthWrite: false,
    fog: false,
  });
}
