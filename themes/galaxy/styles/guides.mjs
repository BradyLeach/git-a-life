import { BufferGeometry, Color, Float32BufferAttribute, LineSegments, ShaderMaterial } from 'three';

export function createGuides({ orbits, links }) {
  const guides = new LineSegments(new BufferGeometry(), new ShaderMaterial({
    uniforms: {
      orbitFade: { value: orbits.fade },
      linkFade: { value: links.fade },
      orbitColor: { value: new Color(orbits.color) },
      linkColor: { value: new Color(links.color) },
      orbitOpacity: { value: orbits.opacity },
      linkOpacity: { value: links.opacity },
    },
    vertexShader: `
      attribute vec4 guideCenter;
      uniform vec2 orbitFade;
      uniform vec2 linkFade;
      varying float visibility;
      varying float relationship;

      void main() {
        relationship = float(guideCenter.w < 0.0);
        float distance = length((modelViewMatrix * vec4(guideCenter.xyz, 1.0)).xyz);
        // Projected system diameter as a fraction of viewport height.
        float height = 0.5 * abs(guideCenter.w) * projectionMatrix[1][1] / max(distance, 0.001);
        vec2 fade = mix(orbitFade, linkFade, relationship);
        visibility = smoothstep(fade.x, fade.y, height);
        gl_Position = visibility > 0.0
          ? projectionMatrix * modelViewMatrix * vec4(position, 1.0)
          : vec4(2.0, 2.0, 2.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 orbitColor;
      uniform vec3 linkColor;
      uniform float orbitOpacity;
      uniform float linkOpacity;
      varying float visibility;
      varying float relationship;

      void main() {
        gl_FragColor = vec4(mix(orbitColor, linkColor, relationship),
          visibility * mix(orbitOpacity, linkOpacity, relationship));
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  }));
  guides.name = 'Orbital paths';
  return guides;
}

export function guideGeometry(entities, byId, kinds) {
  const segments = [];
  const centers = [];
  const orbits = new Set();
  const add = (start, end, center, scale) => {
    segments.push(...start, ...end);
    centers.push(...center, scale, ...center, scale);
  };
  const samples = 56;
  for (const entity of entities) {
    const parent = byId.get(entity.parentId);
    if (!parent) continue;
    const kind = kinds[entity.type];
    if (kind === 'starSystem') {
      if (entity.clusterId === parent.clusterId) {
        add(entity.position, parent.position, entity.position, -entity.scale);
      }
      continue;
    }
    if (kind !== 'planet') continue;
    const [x, starY, z] = parent.position;
    const normal = parent.orbitNormal;
    const y = normal ? starY : entity.position[1];
    const radius = Math.hypot(entity.position[0] - x, entity.position[1] - y, entity.position[2] - z);
    const key = `${parent.id}\0${Math.round(y * 1000)}\0${Math.round(radius * 1000)}`;
    if (!radius || orbits.has(key)) continue;
    orbits.add(key);
    const [radialX, radialY, radialZ] = normal
      ? [entity.position[0] - x, entity.position[1] - y, entity.position[2] - z] : [radius, 0, 0];
    const [nx, ny, nz] = normal ?? [0, 1, 0];
    const tangentX = radialY * nz - radialZ * ny;
    const tangentY = radialZ * nx - radialX * nz;
    const tangentZ = radialX * ny - radialY * nx;
    let previousX = x + radialX;
    let previousY = y + radialY;
    let previousZ = z + radialZ;
    for (let index = 1; index <= samples; index++) {
      const angle = index / samples * 2 * Math.PI;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const nextX = x + cosine * radialX + sine * tangentX;
      const nextY = y + cosine * radialY + sine * tangentY;
      const nextZ = z + cosine * radialZ + sine * tangentZ;
      segments.push(previousX, previousY, previousZ, nextX, nextY, nextZ);
      centers.push(x, starY, z, parent.scale, x, starY, z, parent.scale);
      previousX = nextX;
      previousY = nextY;
      previousZ = nextZ;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(segments, 3));
  geometry.setAttribute('guideCenter', new Float32BufferAttribute(centers, 4));
  return geometry;
}
