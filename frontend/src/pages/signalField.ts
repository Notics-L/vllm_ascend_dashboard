import {
  DoubleSide,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderer,
} from 'three'

// Each sheet bends between two edges. Paired folds echo the blue/gold V
// and the Ascend peak without placing a second wordmark behind the form.
const vertexShader = `
  uniform float sheet;
  uniform float roll;
  uniform vec2 scale;
  uniform vec2 offset;
  varying vec3 vSurface;
  varying vec2 vUv;
  void main() {
    float u = uv.x;
    float v = uv.y;
    float phase = sheet * .75;
    float arc = sin(3.14159 * u);
    vec2 lo, hi;
    if (sheet < .5) {
      lo = mix(vec2(-1.4,.45), vec2(-.08,-.84), u);
      hi = mix(vec2(-1.3,1.04), vec2(.34,-.53), u);
    } else if (sheet < 1.5) {
      lo = mix(vec2(-.08,-.84), vec2(1.24,1.19), u);
      hi = mix(vec2(-.47,-.50), vec2(.52,1.03), u);
    } else if (sheet < 2.5) {
      lo = mix(vec2(-1.29,-1.04), vec2(.51,.24), u);
      hi = mix(vec2(-1.16,-.56), vec2(.63,.90), u);
    } else {
      lo = mix(vec2(.20,.48), vec2(1.10,-.96), u);
      hi = mix(vec2(.63,.90), vec2(1.55,-.32), u);
    }
    float twist = 4.2*u + .95*sin(phase-u*2.) + sheet*2.;
    vec2 p = mix(lo,hi,v);
    p.x += arc * .16*cos(twist + v*1.9);
    p.y += arc * .11*sin(twist + v*2.);
    bool left = sheet < 1.5;
    float z = .24*sin(twist + v*2.3) + .34*v + .08*cos(phase);
    float yaw = left ? 0. : .30*sin(2.4);
    p.x = cos(yaw)*p.x + sin(yaw)*(z-.17)*arc;
    mat2 turn = mat2(cos(roll),sin(roll),-sin(roll),cos(roll));
    p = turn*p;
    vSurface = vec3(p,z);
    vUv = uv;
    gl_Position = vec4(offset + scale*p,z*.3,1.);
  }
`

const fragmentShader = `
  varying vec3 vSurface;
  varying vec2 vUv;
  uniform float sheet;
  void main() {
    vec3 normal = normalize(cross(dFdx(vSurface), dFdy(vSurface)));
    vec2 d = min(vUv, 1.-vUv);
    vec2 corner = .10 - d * vec2(3.,1.);
    float edge = .10-length(max(corner,0.))-min(max(corner.x,corner.y),0.);
    if (edge < 0.) discard;
    float fresnel = pow(1.-abs(normal.z), 2.);
    float ridge = exp(-edge * 22.);
    vec3 ink = sheet < .5 ? vec3(.99,.57,.04) :
               sheet < 1.5 ? vec3(.035,.32,.97) : vec3(.99,.12,.20);
    vec3 ice = sheet < .5 ? vec3(1.,.89,.54) :
               sheet < 1.5 ? vec3(.40,.74,1.) : vec3(1.,.61,.57);
    float shade = .5+.5*sin(vSurface.z*6.+sheet);
    vec3 color = mix(vec3(1.), ice, .15+.74*shade);
    color = mix(color, ink, min(1.,fresnel + .88*ridge + .24*shade));
    float gloss = pow(abs(dot(normal,normalize(vec3(-.4,.25,.88)))), 18.);
    float light = 6.28*vUv.x + 1.8*vSurface.z + sheet*1.2;
    float sweep = pow(.5+.5*cos(light), 16.);
    float glint = pow(.5+.5*cos(light+.45), 110.);
    float rim = exp(-abs(edge-.026)*110.) + .6*exp(-abs(edge-.052)*180.);
    color = mix(color,vec3(1.),min(.98,gloss+.6*sweep+.44*glint+.93*rim+exp(-edge*320.)));
    float opacity = .30+shade*.38+.4*fresnel+.48*ridge;
    gl_FragColor = vec4(color, min(.96, opacity));
  }
`

export function createSignalField(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' })
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 3
  const scene = new Scene()
  const geometry = new PlaneGeometry(2, 1, 144, 40)
  const scale = new Vector2()
  const poses = [0.12, -0.09].map((roll) => ({ offset: { value: new Vector2() }, roll: { value: roll } }))
  const materials = [0, 1, 2, 3].map((sheet) => {
    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { scale: { value: scale }, sheet: { value: sheet }, ...poses[sheet < 2 ? 0 : 1] },
    })
    material.forceSinglePass = true
    const mesh = new Mesh(geometry, material)
    mesh.renderOrder = sheet
    mesh.frustumCulled = false
    scene.add(mesh)
    return material
  })

  // Static composition: only redraw when the canvas changes size or WebGL recovers.
  function render() {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h) return
    const narrow = w < 780
    const radius = narrow ? Math.min(w * 0.52, h * 0.32) : Math.min(w * 0.29, h * 0.51)
    scale.set((2 * radius) / w, (2 * radius) / h)
    const x = narrow ? 0.68 : 0.7
    const y = narrow ? -0.72 : 0.12
    poses[0].offset.value.set(-x, -y + scale.y * 0.1)
    poses[1].offset.value.set(x + scale.x * 0.05, y - scale.y * 0.074)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5, 1920 / w))
    renderer.setSize(w, h, false)
    renderer.render(scene, camera)
  }

  const observer = new ResizeObserver(render)
  observer.observe(canvas)
  canvas.addEventListener('webglcontextrestored', render)
  return () => {
    observer.disconnect()
    canvas.removeEventListener('webglcontextrestored', render)
    geometry.dispose()
    materials.forEach((material) => material.dispose())
    renderer.dispose()
  }
}
