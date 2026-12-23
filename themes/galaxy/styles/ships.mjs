import {
  AdditiveBlending, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group,
  Mesh, MeshStandardMaterial, Points, PointsMaterial,
} from 'three';

function hullGeometry({ metal, panel, canopy }, swept) {
  const positions = [];
  const colors = [];
  const emissions = [];
  const steel = new Color(metal);
  const dark = new Color(panel);
  const glass = new Color(canopy);
  const white = new Color('#eff6ff');
  const face = (corners, tint, emission = 0) => {
    for (let i = 1; i + 1 < corners.length; i++) {
      for (const corner of [corners[0], corners[i], corners[i + 1]]) {
        positions.push(...corner);
        colors.push(tint.r, tint.g, tint.b);
        emissions.push(emission);
      }
    }
  };

  const nose = [0, 0.012, 0.55];
  const chine = [0, 0.12, 0.16];
  const spine = [0, 0.157, -0.27];
  const stern = [0, 0.052, -0.43];
  for (const side of [-1, 1]) {
    const p = (x, y, z) => [side * x, y, z];
    const shoulder = p(0.15, 0.032, 0.04);
    const quarter = p(0.182, 0.016, -0.27);
    const heel = p(0.128, -0.045, -0.38);
    const elbow = p(swept ? 0.4 : 0.35, 0.034, swept ? -0.22 : -0.08);
    const wingTip = p(swept ? 0.43 : 0.39, 0.018, -0.33);
    const wingTail = p(0.275, -0.024, -0.37);
    face([nose, shoulder, chine], steel);
    face([chine, shoulder, quarter, spine], steel);
    face([spine, quarter, heel, stern], dark);
    face([nose, [0, -0.075, -0.19], heel, quarter, shoulder], dark);
    face([shoulder, elbow, wingTip, wingTail, quarter], steel);
    const lowerWing = [shoulder, quarter, wingTail, wingTip, elbow].map(([x, y, z]) => [x, y - 0.024, z]);
    face(lowerWing, dark);
    face([wingTip, wingTail, lowerWing[2], lowerWing[3]], dark);
    face([elbow, wingTip, lowerWing[3], lowerWing[4]], steel);
    face([p(0.205, 0.03, -0.047), p(0.382, 0.043, -0.22), p(0.355, 0.039, -0.247), p(0.194, 0.031, -0.078)], white, 0.78);
    face([chine, p(0.083, 0.098, 0.113), p(0.074, 0.162, -0.046), [0, 0.199, -0.067]], glass, 0.15);
    face([[0, 0.199, -0.067], p(0.074, 0.162, -0.046), p(0.071, 0.13, -0.15), [0, 0.16, -0.17]], dark);

    const engineFront = p(0.215, 0.072, -0.08);
    const podTop = p(0.245, 0.082, -0.353);
    const podOuter = p(0.316, 0.009, -0.35);
    const podBottom = p(0.249, -0.05, -0.405);
    const podInner = p(0.184, -0.004, -0.366);
    face([engineFront, podOuter, podTop], steel);
    face([engineFront, podTop, podInner], dark);
    face([engineFront, podInner, podBottom, podOuter], dark);
    face([podTop, podOuter, podBottom, podInner], steel);
    face([p(0.245, 0.056, -0.385), p(0.291, 0.01, -0.402),
      p(0.249, -0.035, -0.425), p(0.209, 0.002, -0.402)], white, 1.4);
    face([p(0.212, 0.065, -0.293), p(0.254, 0.082, -0.305), p(0.273, 0.156, -0.369),
      p(0.244, 0.128, -0.383)], dark);
  }
  face([[0, 0.072, 0.30], [0.032, 0.097, 0.365], [0, 0.133, 0.415], [-0.032, 0.097, 0.365]], white, 0.46);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setAttribute('engineLight', new Float32BufferAttribute(emissions, 1));
  geometry.computeVertexNormals();
  return geometry;
}

export function createShips(style, glow, own) {
  const hulls = [own(hullGeometry(style.hull, false)), own(hullGeometry(style.hull, true))];
  const thrusters = own(new BufferGeometry()).setAttribute('position',
    new Float32BufferAttribute([-0.247, 0.01, -0.44, 0.247, 0.01, -0.44], 3));
  const looks = style.ships.map((color) => {
    const emission = new Color(color);
    const hull = own(new MeshStandardMaterial({
      color: emission.clone().lerp(new Color('#ffffff'), 0.8), side: DoubleSide, vertexColors: true,
      roughness: style.hull.roughness, metalness: 0.26,
    }));
    hull.onBeforeCompile = (shader) => {
      shader.uniforms.teamColor = { value: emission };
      shader.vertexShader = 'attribute float engineLight; varying float vEngine;\n' + shader.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEngine = engineLight;');
      shader.fragmentShader = 'uniform vec3 teamColor; varying float vEngine;\n' + shader.fragmentShader
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vEngine * teamColor;');
    };
    const exhaust = own(new PointsMaterial({
      map: glow, color, size: 0.34, transparent: true, opacity: style.hull.engineGlow,
      blending: AdditiveBlending, depthWrite: false,
    }));
    return { color, hull, exhaust };
  });

  return (random) => {
    const look = looks[Math.floor(random() * looks.length)];
    const group = new Group();
    group.userData.trailColor = look.color;
    group.add(new Mesh(hulls[Math.floor(random() * hulls.length)], look.hull), new Points(thrusters, look.exhaust));
    group.rotation.y = random() * 2 * Math.PI;
    return group;
  };
}
