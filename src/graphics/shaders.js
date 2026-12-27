export const MAX_LIGHTS = 16;
export const MAX_CASCADES = 3;

/** Fixed texture units, so samplers only need to be assigned when a program is built. */
export const UNITS = {
  uShadowMap: 0, uIrradiance: 1, uEnvironment: 2, uMap: 3, uNormalMap: 4, uOrmMap: 5, uEmissiveMap: 6, uJoints: 7,
};
export const FIRST_CUSTOM_UNIT = 8;

/** Float offsets into the Frame uniform block below. Keep the two in step. */
export const FRAME = {
  viewProj: 0, view: 16, invViewProj: 32, shadow: 48, cascadeFar: 96, cascadeTexel: 100,
  camera: 104, sunDir: 108, sunColor: 112, fog: 116, misc: 120, skyLight: 124,
  lightPos: 128, lightColor: 128 + 4 * MAX_LIGHTS, lightDir: 128 + 8 * MAX_LIGHTS, lightSpot: 128 + 12 * MAX_LIGHTS,
  size: 128 + 16 * MAX_LIGHTS,
};

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp samplerCube;
precision highp sampler2DArrayShadow;
`;

const FRAME_BLOCK = `
layout(std140) uniform Frame {
  mat4 uViewProj;      // for points relative to uCamera, which keeps them exact far from the origin
  mat4 uView;
  mat4 uInvViewProj;   // gives points relative to uCamera
  mat4 uShadow[${MAX_CASCADES}];
  vec4 uCascadeFar;    // view distance where each cascade ends
  vec4 uCascadeTexel;  // world size of one shadow texel
  vec4 uCamera;        // position, time
  vec4 uSunDir;        // toward the sun, shadows on
  vec4 uSunColor;      // color, cascade count
  vec4 uFog;           // density, height falloff, base height, ambient strength (sky brightness included)
  vec4 uMisc;          // light count, last environment mip, shadow texel in UV, far plane
  vec4 uSkyLight;      // brightness of the sky, stars, slope of the fog along x and z
  vec4 uLightPos[${MAX_LIGHTS}];    // position, range
  vec4 uLightColor[${MAX_LIGHTS}];
  vec4 uLightDir[${MAX_LIGHTS}];
  vec4 uLightSpot[${MAX_LIGHTS}];   // cone scale, cone offset
};
#define uTime uCamera.w
`;

export const NOISE = `
float hash(ivec3 p) {
  uvec3 q = uvec3(p) * uvec3(1597334673u, 3812015801u, 2798796415u);
  return float((q.x ^ q.y ^ q.z) * 1597334673u) * (1.0 / 4294967295.0);
}
float noise(vec3 p) {
  vec3 f = floor(p), u = p - f;
  ivec3 i = ivec3(f);
  u = u * u * (3.0 - 2.0 * u);
  return mix(
    mix(mix(hash(i), hash(i + ivec3(1,0,0)), u.x), mix(hash(i + ivec3(0,1,0)), hash(i + ivec3(1,1,0)), u.x), u.y),
    mix(mix(hash(i + ivec3(0,0,1)), hash(i + ivec3(1,0,1)), u.x), mix(hash(i + ivec3(0,1,1)), hash(i + ivec3(1,1,1)), u.x), u.y),
    u.z);
}
// The flat version costs half as much.
float noise(vec2 p) {
  vec2 f = floor(p), u = p - f;
  ivec3 i = ivec3(ivec2(f), 0);
  u = u * u * (3.0 - 2.0 * u);
  return mix(mix(hash(i), hash(i + ivec3(1,0,0)), u.x), mix(hash(i + ivec3(0,1,0)), hash(i + ivec3(1,1,0)), u.x), u.y);
}
float fbm(vec3 p) {
  float sum = 0.0, amp = 0.5;
  for (int i = 0; i < 4; i++) { sum += amp * noise(p); p = p * 2.03 + 17.1; amp *= 0.5; }
  return sum;
}
`;

const FOG = `
uniform samplerCube uEnvironment;
// Fraction of light lost between the camera and a point, with density falling off with height.
float fogAmount(vec3 toPoint, float dist) {
  if (uFog.x <= 0.0) return 0.0;
  float start = exp(-clamp(uFog.y * (uCamera.y - uFog.z), -20.0, 20.0));
  float k = uFog.y * (toPoint.y - dot(uSkyLight.zw, toPoint.xz));
  float path = abs(k) > 1e-4 ? (1.0 - exp(-clamp(k, -30.0, 30.0))) / k : 1.0;
  return 1.0 - exp(-min(uFog.x * start * path * dist, 40.0));
}
// Taking the color from the sky makes distant objects melt into the horizon behind them.
vec3 fogColor(vec3 dir) {
  return textureLod(uEnvironment, normalize(vec3(dir.x, max(dir.y, 0.02), dir.z)), 3.0).rgb * uSkyLight.x;
}
`;

/**
 * Vertex shader shared by the lit and depth passes. Every mesh is drawn instanced,
 * so there is one code path whether a batch holds one object or a thousand.
 */
export const meshVertex = (defines, { uniforms, vertex }) => `${HEADER}${defines}${FRAME_BLOCK}
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec4 aColor;
layout(location = 4) in uvec4 aJoints;
layout(location = 5) in vec4 aWeights;
layout(location = 6) in mat4 iModel;
layout(location = 10) in vec4 iTint;
${uniforms}
#ifdef SKINNED
uniform sampler2D uJoints;
mat4 joint(uint i) {
  int y = int(i);
  return mat4(texelFetch(uJoints, ivec2(0, y), 0), texelFetch(uJoints, ivec2(1, y), 0),
              texelFetch(uJoints, ivec2(2, y), 0), texelFetch(uJoints, ivec2(3, y), 0));
}
#endif
#ifdef DISPLACED
${NOISE}
void displace(inout vec3 position, inout vec3 normal, inout vec4 tint) {
${vertex}
}
#endif
#ifdef DEPTH_PASS
uniform mat4 uLightMatrix;
#endif
out vec3 vWorld;
out vec3 vNormal;
out vec3 vLocal;
out vec3 vLocalNormal;
out vec2 vUv;
out vec4 vTint;

void main() {
  vec3 p = aPosition, n = aNormal;
  vec4 tint = iTint;
#ifdef SKINNED
  mat4 skin = joint(aJoints.x) * aWeights.x + joint(aJoints.y) * aWeights.y + joint(aJoints.z) * aWeights.z + joint(aJoints.w) * aWeights.w;
  p = (skin * vec4(p, 1.0)).xyz;
  n = mat3(skin) * n;
#endif
#ifdef DISPLACED
  displace(p, n, tint);
#endif
  vec3 scaleSq = vec3(dot(iModel[0].xyz, iModel[0].xyz), dot(iModel[1].xyz, iModel[1].xyz), dot(iModel[2].xyz, iModel[2].xyz));
  vec3 offset = mat3(iModel) * p;
  vWorld = offset + iModel[3].xyz;
  // The cofactor matrix keeps normals right under any scale or shear.
  vec3 mx = iModel[0].xyz, my = iModel[1].xyz, mz = iModel[2].xyz, cx = cross(my, mz);
  vNormal = (cx * n.x + cross(mz, mx) * n.y + cross(mx, my) * n.z) * sign(dot(mx, cx));
  vLocal = p * sqrt(scaleSq);
  vLocalNormal = n;
  vUv = aUv;
  vTint = tint;
#ifdef VERTEX_COLORS
  vTint *= aColor;
#endif
#ifdef DEPTH_PASS
  gl_Position = uLightMatrix * vec4(vWorld, 1.0);
  // Casters in front of the shadow volume are flattened onto its near side instead of being clipped.
  gl_Position.z = max(gl_Position.z, -gl_Position.w);
#else
  // The bottom row holds what was lost when the position was rounded to single precision.
  vec3 rest = vec3(iModel[0].w, iModel[1].w, iModel[2].w);
  gl_Position = uViewProj * vec4(offset + (iModel[3].xyz - uCamera.xyz) + rest, 1.0);
#endif
}
`;

const SURFACE_INPUTS = `
in vec3 vWorld;
in vec3 vNormal;
in vec3 vLocal;
in vec3 vLocalNormal;
in vec2 vUv;
in vec4 vTint;
uniform vec4 uColor;
uniform vec4 uParams;  // metalness, roughness, normal scale, alpha cutoff
uniform vec2 uUvScale;
#ifdef USE_MAP
uniform sampler2D uMap;
#endif
`;

export const depthFragment = (defines) => `${HEADER}${defines}${SURFACE_INPUTS}
void main() {
#ifdef ALPHA_TEST
  float alpha = uColor.a * vTint.a;
  #ifdef USE_MAP
  alpha *= texture(uMap, vUv * uUvScale).a;
  #endif
  if (alpha < uParams.w) discard;
#endif
}
`;

export const litFragment = (defines, { uniforms, surface }) => `${HEADER}${defines}${FRAME_BLOCK}${SURFACE_INPUTS}${FOG}
uniform samplerCube uIrradiance;
uniform sampler2DArrayShadow uShadowMap;
uniform vec3 uEmissive;
#ifdef USE_NORMAL_MAP
uniform sampler2D uNormalMap;
#endif
#ifdef USE_ORM_MAP
uniform sampler2D uOrmMap;
#endif
#ifdef USE_EMISSIVE_MAP
uniform sampler2D uEmissiveMap;
#endif
${uniforms}
out vec4 outColor;

struct Surface {
  vec3 albedo; float metalness; float roughness; vec3 normal; vec3 emissive; float alpha; float ao;
  vec3 world; vec3 local; vec3 localNormal; vec2 uv;
};
#ifdef CUSTOM_SURFACE
${NOISE}
void surface(inout Surface s) {
${surface}
}
#endif

const float PI = 3.14159265;

#ifdef USE_NORMAL_MAP
// Tangent frame from screen-space derivatives, so meshes don't need to carry tangents.
vec3 perturb(vec3 N, vec3 world, vec2 uv, vec3 map) {
  vec3 dp1 = dFdx(world), dp2 = dFdy(world);
  vec2 duv1 = dFdx(uv), duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float inv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-20));
  return normalize(mat3(T * inv, B * inv, N) * map);
}
#endif

float cascadeShadow(int c, vec3 world, vec3 N, float NoL) {
  // Shifting along the normal by about a texel hides self-shadowing without detaching the shadow.
  vec3 p = world + N * uCascadeTexel[c] * (1.0 + 2.0 * (1.0 - NoL));
  vec3 q = (uShadow[c] * vec4(p, 1.0)).xyz;
  vec4 r = vec4(q.xy, float(c), min(q.z, 1.0));
#ifdef MATTE
  return texture(uShadowMap, r);
#endif
  vec2 t = vec2(uMisc.z, 0.0);
  // The corners come first: when they agree, the pixel is not on a shadow's edge and the rest can be skipped.
  float sum = texture(uShadowMap, r + vec4(t.xx, 0.0, 0.0)) + texture(uShadowMap, r - vec4(t.xx, 0.0, 0.0)) +
    texture(uShadowMap, r + vec4(t.x, -t.x, 0.0, 0.0)) + texture(uShadowMap, r + vec4(-t.x, t.x, 0.0, 0.0));
  if (sum == 0.0 || sum == 4.0) return sum * 0.25;
  sum += texture(uShadowMap, r) + texture(uShadowMap, r + vec4(t.xy, 0.0, 0.0)) + texture(uShadowMap, r - vec4(t.xy, 0.0, 0.0)) +
    texture(uShadowMap, r + vec4(t.yx, 0.0, 0.0)) + texture(uShadowMap, r - vec4(t.yx, 0.0, 0.0));
  return sum / 9.0;
}

float sunShadow(vec3 world, vec3 N, float NoL) {
  if (uSunDir.w == 0.0) return 1.0;
  float depth = -(uView[0].z * world.x + uView[1].z * world.y + uView[2].z * world.z + uView[3].z);
  int count = int(uSunColor.w), c = 0;
  while (c < count && depth > uCascadeFar[c]) c++;
  if (c >= count) return 1.0;
  float shadow = cascadeShadow(c, world, N, NoL);
  // Blend across the last tenth of each cascade to hide the change in resolution.
  float start = uCascadeFar[c] * 0.9, blend = clamp((depth - start) / (uCascadeFar[c] - start), 0.0, 1.0);
  if (blend > 0.0) shadow = mix(shadow, c + 1 < count ? cascadeShadow(c + 1, world, N, NoL) : 1.0, blend);
  return shadow;
}

vec3 brdf(vec3 N, vec3 V, vec3 L, float NoV, float NoL, vec3 diffuse, vec3 F0, float a2) {
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0), LoH = max(dot(L, H), 0.0);
  float d = (NoH * a2 - NoH) * NoH + 1.0;
  float D = a2 / (PI * d * d);
  float vis = 0.5 / max(NoL * sqrt(NoV * NoV * (1.0 - a2) + a2) + NoV * sqrt(NoL * NoL * (1.0 - a2) + a2), 1e-5);
  vec3 F = F0 + (clamp(50.0 * F0.g, 0.0, 1.0) - F0) * pow(1.0 - LoH, 5.0);
  return (diffuse * (1.0 - F) / PI + D * vis * F) * NoL;
}

void main() {
  Surface s;
  s.world = vWorld;
  s.local = vLocal;
  s.localNormal = normalize(vLocalNormal);
  s.uv = vUv * uUvScale;
  s.normal = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  vec4 base = uColor * vTint;
#ifdef USE_MAP
  base *= texture(uMap, s.uv);
#endif
  s.albedo = base.rgb;
  s.alpha = base.a;
  s.metalness = uParams.x;
  s.roughness = uParams.y;
  s.ao = 1.0;
  s.emissive = uEmissive;
#ifdef USE_ORM_MAP
  vec3 orm = texture(uOrmMap, s.uv).rgb;
  s.ao = orm.r;
  s.roughness *= orm.g;
  s.metalness *= orm.b;
#endif
#ifdef USE_EMISSIVE_MAP
  s.emissive *= texture(uEmissiveMap, s.uv).rgb;
#endif
#ifdef USE_NORMAL_MAP
  vec3 bump = texture(uNormalMap, s.uv).xyz * 2.0 - 1.0;
  s.normal = perturb(s.normal, vWorld, s.uv, vec3(bump.xy * uParams.z, bump.z));
#endif
#ifdef CUSTOM_SURFACE
  surface(s);
  s.normal = normalize(s.normal);
#endif
#ifdef ALPHA_TEST
  if (s.alpha < uParams.w) discard;
#endif

  vec3 N = s.normal, toCamera = uCamera.xyz - vWorld;
  float dist = length(toCamera);
  vec3 V = toCamera / dist;
#ifdef MATTE
  vec3 color = s.emissive + s.albedo * texture(uIrradiance, N).rgb * s.ao * uFog.w;
  float facing = dot(N, uSunDir.xyz);
  if (facing > 0.0) {
    float lit = facing / PI;
  #ifdef RECEIVE_SHADOW
    lit *= sunShadow(vWorld, normalize(vNormal), facing);
  #endif
    color += s.albedo * uSunColor.rgb * lit;
  }
  int lights = int(uMisc.x);
  for (int i = 0; i < lights; i++) {
    vec3 toLight = uLightPos[i].xyz - vWorld;
    float d2 = dot(toLight, toLight), range = uLightPos[i].w;
    if (d2 > range * range) continue;
    vec3 L = toLight * inversesqrt(max(d2, 1e-8));
    float f = d2 / (range * range), window = 1.0 - f * f;
    float cone = clamp(dot(-L, uLightDir[i].xyz) * uLightSpot[i].x + uLightSpot[i].y, 0.0, 1.0);
    // Grass and cloth let light around their edges, so it reaches a little past a right angle.
    color += s.albedo * uLightColor[i].rgb * (max(dot(N, L) * 0.65 + 0.35, 0.0) / PI * window * window * cone * cone / max(d2, 0.01));
  }
#else
  float NoV = clamp(dot(N, V), 1e-3, 1.0);
  float rough = clamp(s.roughness, 0.045, 1.0);
  // Widen highlights where the normal changes quickly between pixels, or they would sparkle.
  vec3 ndx = dFdx(N), ndy = dFdy(N);
  float a = rough * rough;
  float a2 = min(a * a + min(0.5 * (dot(ndx, ndx) + dot(ndy, ndy)), 0.18), 1.0);
  rough = sqrt(sqrt(a2));
  vec3 F0 = mix(vec3(0.04), s.albedo, s.metalness);
  vec3 diffuse = s.albedo * (1.0 - s.metalness);

  vec3 color = s.emissive;

  float sunNoL = clamp(dot(N, uSunDir.xyz), 0.0, 1.0);
  if (sunNoL > 0.0 && dot(uSunColor.rgb, vec3(1.0)) > 0.0) {
    float shadow = 1.0;
#ifdef RECEIVE_SHADOW
    shadow = sunShadow(vWorld, normalize(vNormal), sunNoL);
#endif
    if (shadow > 0.0) color += brdf(N, V, uSunDir.xyz, NoV, sunNoL, diffuse, F0, a2) * uSunColor.rgb * shadow;
  }

  int lights = int(uMisc.x);
  for (int i = 0; i < lights; i++) {
    vec3 toLight = uLightPos[i].xyz - vWorld;
    float d2 = dot(toLight, toLight), range = uLightPos[i].w;
    if (d2 > range * range) continue;
    vec3 L = toLight * inversesqrt(max(d2, 1e-8));
    float NoL = dot(N, L);
    if (NoL <= 0.0) continue;
    float f = d2 / (range * range), window = 1.0 - f * f;
    float cone = clamp(dot(-L, uLightDir[i].xyz) * uLightSpot[i].x + uLightSpot[i].y, 0.0, 1.0);
    float fade = window * window * cone * cone / max(d2, 0.01);
    color += brdf(N, V, L, NoV, NoL, diffuse, F0, a2) * uLightColor[i].rgb * fade;
  }

  // Light from the sky: a blurred version of it for diffuse, a roughness-matched one for reflections.
  vec4 r = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
  vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
  vec3 R = reflect(-V, N);
  vec3 ambient = diffuse * texture(uIrradiance, N).rgb;
  vec3 mirror = textureLod(uEnvironment, R, rough * uMisc.y).rgb * (F0 * ab.x + ab.y * clamp(50.0 * F0.g, 0.0, 1.0));
  float specAo = clamp(pow(NoV + s.ao, exp2(-16.0 * rough - 1.0)) - 1.0 + s.ao, 0.0, 1.0);
  color += (ambient * s.ao + mirror * specAo) * uFog.w;
#endif

  float fog = fogAmount(-toCamera, dist);
  color = mix(color, fogColor(-V), fog);
  outColor = vec4(min(color, vec3(500.0)), 1.0);
#ifdef TRANSPARENT
  outColor = vec4(outColor.rgb * s.alpha, s.alpha);
#endif
}
`;

/** One triangle that covers the screen, made without any vertex data. */
export const fullscreenVertex = `${HEADER}
out vec2 vUv;
void main() {
  vUv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
}
`;

const CUBE_DIRECTION = `
uniform int uFace;
vec3 cubeDirection(vec2 uv) {
  vec2 p = uv * 2.0 - 1.0;
  if (uFace == 0) return normalize(vec3(1.0, -p.y, -p.x));
  if (uFace == 1) return normalize(vec3(-1.0, -p.y, p.x));
  if (uFace == 2) return normalize(vec3(p.x, 1.0, p.y));
  if (uFace == 3) return normalize(vec3(p.x, -1.0, -p.y));
  if (uFace == 4) return normalize(vec3(p.x, -p.y, 1.0));
  return normalize(vec3(-p.x, -p.y, -1.0));
}
`;

/** Paints the shape of the clouds into one face of a cube map. It never changes; how much of it shows does. */
export const cloudBakeFragment = `${HEADER}${CUBE_DIRECTION}${NOISE}
in vec2 vUv;
out vec4 outColor;
void main() {
  vec3 d = cubeDirection(vUv);
  // Clouds sit on a flat layer, so they shrink toward the horizon like real ones.
  vec3 p = vec3(d.xz / (max(d.y, 0.0) + 0.12), 0.0) * 1.1;
  outColor = vec4(fbm(p + 0.7 * fbm(p * 1.7 + 4.0)));
}
`;

/** The sky itself, cheap enough to work out for every pixel of every frame, so it can change without a hitch. */
const SKY = `
uniform samplerCube uClouds;
uniform vec3 uZenith, uHorizon, uGround, uGlow, uCloudColor, uSun;
uniform vec3 uCover;  // cloud cover, cosine and sine of how far the clouds have turned
// Color of the sky in a direction, before its brightness, and how much cloud is in the way there.
vec4 skyColor(vec3 d, float lod) {
  float h = d.y, mu = max(dot(d, uSun), 0.0), cover = 0.0;
  vec3 c = mix(uHorizon, uZenith, 1.0 - pow(1.0 - max(h, 0.0), 2.6));
  c += uGlow * (0.22 * pow(mu, 5.0) + 0.5 * pow(mu, 40.0) + 1.2 * pow(mu, 400.0));
  if (h > 0.0 && uCover.x > 0.0) {
    float shape = textureLod(uClouds, vec3(d.x * uCover.y - d.z * uCover.z, h, d.x * uCover.z + d.z * uCover.y), lod).r;
    cover = smoothstep(1.0 - uCover.x * 0.75, 1.15 - uCover.x * 0.45, shape * 1.5) * smoothstep(0.02, 0.3, h);
    c = mix(c, uCloudColor * (0.75 + 0.5 * pow(mu, 3.0)) + uGlow * 0.4 * pow(mu, 6.0), cover);
  }
  return vec4(mix(uGround, c, smoothstep(-0.25, 0.0, h)), cover);
}
`;

/** Paints the sky into one face of a cube map, as the source of the light it casts. */
export const skyBakeFragment = `${HEADER}${CUBE_DIRECTION}${SKY}
in vec2 vUv;
out vec4 outColor;
void main() { outColor = vec4(skyColor(cubeDirection(vUv), 1.0).rgb, 1.0); }
`;

/** Blurs the sky for rough reflections (one roughness per mip) or for diffuse light. */
export const envFilterFragment = `${HEADER}${CUBE_DIRECTION}
in vec2 vUv;
out vec4 outColor;
uniform samplerCube uSource;
uniform float uRoughness;  // negative for diffuse
uniform float uSourceSize;
const float PI = 3.14159265;
const uint COUNT = 64u;
vec2 hammersley(uint i) {
  uint b = i;
  b = (b << 16) | (b >> 16);
  b = ((b & 0x55555555u) << 1) | ((b & 0xAAAAAAAAu) >> 1);
  b = ((b & 0x33333333u) << 2) | ((b & 0xCCCCCCCCu) >> 2);
  b = ((b & 0x0F0F0F0Fu) << 4) | ((b & 0xF0F0F0F0u) >> 4);
  b = ((b & 0x00FF00FFu) << 8) | ((b & 0xFF00FF00u) >> 8);
  return vec2((float(i) + 0.5) / float(COUNT), float(b) * 2.3283064365386963e-10);
}
void main() {
  vec3 N = cubeDirection(vUv);
  if (uRoughness == 0.0) { outColor = vec4(textureLod(uSource, N, 1.0).rgb, 1.0); return; }
  vec3 up = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(up, N)), B = cross(N, T);
  float texel = 4.0 * PI / (6.0 * uSourceSize * uSourceSize), a = uRoughness * uRoughness;
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (uint i = 0u; i < COUNT; i++) {
    vec2 x = hammersley(i);
    float phi = 2.0 * PI * x.x, pdf, weight;
    vec3 L;
    if (uRoughness < 0.0) {
      float s = sqrt(x.y), c = sqrt(1.0 - x.y);
      L = T * (s * cos(phi)) + B * (s * sin(phi)) + N * c;
      pdf = c / PI;
      weight = 1.0;
    } else {
      float c = sqrt((1.0 - x.y) / (1.0 + (a * a - 1.0) * x.y)), s = sqrt(1.0 - c * c);
      vec3 H = T * (s * cos(phi)) + B * (s * sin(phi)) + N * c;
      L = 2.0 * c * H - N;
      weight = dot(N, L);
      float d = c * c * (a * a - 1.0) + 1.0;
      pdf = a * a / (PI * d * d) * 0.25;
    }
    if (weight <= 0.0) continue;
    // Reading a blurrier mip for unlikely directions keeps 64 samples free of noise.
    float lod = 0.5 * log2(1.0 / (float(COUNT) * max(pdf, 1e-5) * texel)) + 1.0;
    sum += textureLod(uSource, L, max(lod, 0.0)).rgb * weight;
    total += weight;
  }
  outColor = vec4(sum / max(total, 1e-4), 1.0);
}
`;

export const skyFragment = `${HEADER}${FRAME_BLOCK}${NOISE}${SKY}${FOG}
in vec2 vUv;
out vec4 outColor;
uniform vec3 uSunDisc;
// One star in a few of the cells that the dome of the sky cuts through.
float stars(vec3 d) {
  vec3 p = d * 150.0, cell = floor(p);
  ivec3 i = ivec3(cell);
  float pick = hash(i);
  if (pick < 0.982) return 0.0;
  vec3 at = cell + 0.3 + 0.4 * vec3(hash(i + 71), hash(i + 137), hash(i + 211));
  return (0.25 + 0.75 * fract(pick * 977.0)) * (1.0 - smoothstep(0.0, 0.34, distance(p, at)));
}
void main() {
  vec4 p = uInvViewProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 d = normalize(p.xyz / p.w);
  vec4 sky = skyColor(d, 0.0);
  vec3 c = sky.rgb * uSkyLight.x;
  if (uSkyLight.y > 0.0 && d.y > 0.0) c += vec3(0.86, 0.92, 1.0) * stars(d) * uSkyLight.y * (1.0 - sky.a);
  c += uSunDisc * (1.0 - sky.a) * smoothstep(0.99985, 0.99995, dot(d, uSunDir.xyz)) * smoothstep(-0.01, 0.01, d.y);
  c = mix(c, fogColor(d), fogAmount(d * uMisc.w, uMisc.w));
  outColor = vec4(c, 1.0);
}
`;

export const particleVertex = `${HEADER}${FRAME_BLOCK}${FOG}
layout(location = 0) in vec4 iPosSize;
layout(location = 1) in vec4 iColor;
out vec2 vCorner;
out vec4 vColor;
void main() {
  vCorner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec3 right = vec3(uView[0].x, uView[1].x, uView[2].x), up = vec3(uView[0].y, uView[1].y, uView[2].y);
  vec3 toPoint = iPosSize.xyz - uCamera.xyz + (right * vCorner.x + up * vCorner.y) * iPosSize.w * 0.5;
  float dist = length(toPoint), fog = fogAmount(toPoint, dist);
  vColor = vec4(mix(iColor.rgb, fogColor(toPoint / dist) * iColor.a, fog), iColor.a);
  gl_Position = uViewProj * vec4(toPoint, 1.0);
}
`;

export const particleFragment = `${HEADER}
in vec2 vCorner;
in vec4 vColor;
out vec4 outColor;
void main() {
  float r = dot(vCorner, vCorner);
  if (r > 1.0) discard;
  outColor = vColor * (1.0 - r) * (1.0 - r);
}
`;

export const lineVertex = `${HEADER}${FRAME_BLOCK}
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aColor;
out vec3 vColor;
void main() {
  vColor = aColor;
  gl_Position = uViewProj * vec4(aPosition - uCamera.xyz, 1.0);
}
`;

export const lineFragment = `${HEADER}
in vec3 vColor;
out vec4 outColor;
void main() { outColor = vec4(vColor, 1.0); }
`;

export const bloomDownFragment = `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uFirst;
vec3 at(float x, float y) { return texture(uSource, vUv + vec2(x, y) * uTexel).rgb; }
// On the first pass, bright pixels count for less, so a single one can't flicker across the screen.
float weight(vec3 c) { return mix(1.0, 1.0 / (1.0 + max(c.r, max(c.g, c.b))), uFirst); }
void main() {
  vec3 a = at(-2.0, 2.0), b = at(0.0, 2.0), c = at(2.0, 2.0);
  vec3 d = at(-2.0, 0.0), e = at(0.0, 0.0), f = at(2.0, 0.0);
  vec3 g = at(-2.0, -2.0), h = at(0.0, -2.0), i = at(2.0, -2.0);
  vec3 j = at(-1.0, 1.0), k = at(1.0, 1.0), l = at(-1.0, -1.0), m = at(1.0, -1.0);
  vec3 g0 = (j + k + l + m) * 0.25, g1 = (a + b + d + e) * 0.25, g2 = (b + c + e + f) * 0.25;
  vec3 g3 = (d + e + g + h) * 0.25, g4 = (e + f + h + i) * 0.25;
  float w0 = 0.5 * weight(g0), w1 = 0.125 * weight(g1), w2 = 0.125 * weight(g2), w3 = 0.125 * weight(g3), w4 = 0.125 * weight(g4);
  outColor = vec4((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
}
`;

export const bloomUpFragment = `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
vec3 at(float x, float y) { return texture(uSource, vUv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 c = at(0.0, 0.0) * 4.0;
  c += (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 2.0;
  c += at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
  outColor = vec4(c / 16.0, 1.0);
}
`;

export const compositeFragment = `${HEADER}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec4 uGrade;  // exposure, bloom strength, vignette
vec3 aces(vec3 c) {
  const mat3 A = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 B = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = A * c;
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  return clamp(B * c, 0.0, 1.0);
}
void main() {
  vec3 c = texture(uScene, vUv).rgb;
  if (uGrade.y > 0.0) c = mix(c, texture(uBloom, vUv).rgb, uGrade.y);
  vec2 q = vUv - 0.5;
  c *= 1.0 - uGrade.z * smoothstep(0.1, 0.75, dot(q, q) * 1.6);
  c = aces(c * uGrade.x * 1.6);
  c = mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  // A little noise breaks up the bands that 8-bit output leaves in smooth gradients.
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  outColor = vec4(c + (n - 0.5) / 255.0, 1.0);
}
`;
