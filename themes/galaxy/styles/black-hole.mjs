import { Color, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';

const vertexShader = /* glsl */ `
  uniform float radius;
  uniform float minimumHeight;
  varying vec3 eye;
  varying vec3 planePoint;
  varying vec3 screenUp;
  varying vec3 screenRight;

  void main() {
    vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float extent = max(radius * length(modelMatrix[0].xyz),
      minimumHeight * -center.z / projectionMatrix[1][1]);
    screenRight = vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x);
    screenUp = vec3(viewMatrix[0].y, viewMatrix[1].y, viewMatrix[2].y);
    eye = (cameraPosition - modelMatrix[3].xyz) / extent;
    planePoint = screenRight * position.x + screenUp * position.y;
    gl_Position = projectionMatrix * (center + vec4(position.xy * extent, 0.0, 0.0));
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D sky;
  uniform float horizon;
  uniform float discRadius;
  uniform float lensStrength;
  uniform float intensity;
  uniform float phase;
  uniform vec3 discNormal;
  uniform vec3 hot;
  uniform vec3 ember;
  varying vec3 eye;
  varying vec3 planePoint;
  varying vec3 screenUp;
  varying vec3 screenRight;
  const float PI = 3.14159265;

  vec3 skyColor(vec3 ray) {
    vec2 uv = vec2(atan(ray.z, -ray.x) / (2.0 * PI) + 1.0, asin(ray.y) / PI + 0.5);
    return texture2D(sky, uv).rgb;
  }

  float discLight(float radius, float angle) {
    float inner = smoothstep(horizon * 1.12, horizon * 1.48, radius);
    float outer = 1.0 - smoothstep(discRadius * 0.58, discRadius, radius);
    float spiral = angle - phase / sqrt(max(radius, 0.1)) - 7.0 * log(max(radius, 0.1));
    float filament = 0.55 + 0.45 * sin(150.0 * radius + 4.0 * sin(spiral * 3.0));
    float gap = 0.69 + 0.31 * sin(252.0 * radius + 2.0 * sin(spiral * 7.0));
    float turbulence = 0.8 + 0.2 * sin(spiral * 9.0 - 53.0 * radius);
    return inner * outer * (0.32 + 0.68 * filament * gap) * turbulence;
  }

  void main() {
    vec3 ray = normalize(planePoint - eye);
    float closest = max(0.0, -dot(eye, ray));
    vec3 miss = eye + ray * closest;
    float distance = length(miss);
    if (distance > 1.0) discard;

    float edge = max(fwidth(distance), 0.001);
    float shadow = 1.0 - smoothstep(horizon - edge, horizon + edge, distance);
    float ring = exp(-pow((distance - horizon * 1.055) / max(edge, horizon * 0.063), 2.0));
    float halo = exp(-7.0 * abs(distance - horizon)) * (1.0 - shadow);

    // Intersect the ray with the accretion plane. Its near side can cross in front of the shadow.
    float planeDot = dot(ray, discNormal);
    float intercept = -dot(eye, discNormal) / ((planeDot < 0.0 ? -1.0 : 1.0) * max(abs(planeDot), 0.0001));
    vec3 diskPoint = eye + ray * intercept;
    float diskRadius = length(diskPoint);
    vec3 tangent = normalize(cross(discNormal, vec3(0.0, 0.0, 1.0)));
    float diskAngle = atan(dot(diskPoint, cross(discNormal, tangent)), dot(diskPoint, tangent) + 0.00001);
    float beaming = 0.71 + 0.29 * sin(diskAngle + 0.55);
    float disk = discLight(diskRadius, diskAngle) * beaming * step(0.0, intercept)
      * mix(1.0, step(intercept, closest), shadow);

    // A secondary image curls the far side of the disc around the silhouette.
    vec2 local = vec2(dot(miss, screenRight), dot(miss, screenUp));
    vec2 axis = vec2(dot(discNormal, screenRight), dot(discNormal, screenUp));
    float inclination = length(axis);
    vec2 pole = inclination > 0.001 ? axis / inclination : vec2(0.0, 1.0);
    float arcAngle = atan(dot(local, pole), dot(local, vec2(pole.y, -pole.x)) + 0.00001);
    float arcRadius = horizon * (1.35 + 0.48 * abs(sin(arcAngle)));
    float arcShape = exp(-pow((distance - arcRadius) / (0.023 + edge), 2.0));
    float arc = arcShape * smoothstep(0.45, 0.95, inclination) *
      (0.27 + 0.73 * smoothstep(-0.5, 0.85, sin(arcAngle))) * (1.0 - shadow);
    arc *= 0.69 + 0.31 * sin(arcAngle * 18.0 - phase * 1.9);

    vec3 bent = normalize(ray - miss * lensStrength / max(horizon * horizon, distance * distance));
    float lens = (1.0 - smoothstep(horizon, 0.91, distance)) * (1.0 - shadow);
    vec3 skyLight = skyColor(bent);
    vec3 emission = (mix(ember, hot, clamp(1.22 - diskRadius, 0.0, 1.0)) * disk * 2.0
      + hot * ring * 0.86 + mix(ember, hot, 0.62) * arc * 1.4 + ember * halo * 0.27) * intensity;
    float alpha = max(shadow, clamp(lens * 0.66 + dot(emission, vec3(0.44)), 0.0, 1.0));
    vec3 color = mix(skyLight * lens, vec3(0.0003, 0.00045, 0.001), shadow) + emission;
    gl_FragColor = vec4(color / max(alpha, 0.0001), alpha);
    #include <colorspace_fragment>
  }
`;

export function createBlackHole(sky, options, own) {
  const { radius, minimumHeight, horizon, discRadius, lensStrength, intensity, tilt, hot, ember } = options;
  const angle = tilt * Math.PI / 180;
  const material = own(new ShaderMaterial({
    uniforms: {
      sky: { value: sky }, radius: { value: radius }, minimumHeight: { value: minimumHeight },
      horizon: { value: horizon }, discRadius: { value: discRadius },
      lensStrength: { value: lensStrength }, intensity: { value: intensity }, phase: { value: 0 },
      discNormal: { value: new Vector3(Math.sin(angle) * 0.72, Math.cos(angle), Math.sin(angle) * 0.69).normalize() },
      hot: { value: new Color(hot) }, ember: { value: new Color(ember) },
    },
    vertexShader, fragmentShader, transparent: true, depthWrite: false,
  }));
  const geometry = own(new PlaneGeometry(2, 2));
  return {
    object() {
      const mesh = new Mesh(geometry, material);
      mesh.name = 'Black hole and accretion disc';
      mesh.frustumCulled = false;
      return mesh;
    },
    tick(time) { material.uniforms.phase.value = time * options.rotationSpeed; },
  };
}
