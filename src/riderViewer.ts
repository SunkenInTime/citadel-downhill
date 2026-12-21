import {
  DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial, PerspectiveCamera,
  Scene, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RIDER } from './config/look';

const views = {
  head: { target: [0, 1.565, -0.22], height: 0.53, width: 0.36, angle: 0.68 },
  rider: { target: [0, 0.91, -0.065], height: 2.14, width: 1.23, angle: 0.95 },
  bike: { target: [0, 0.81, 0], height: 2.35, width: 2.2, angle: 1.18 },
};
type View = keyof typeof views;

async function start() {
  const canvas = document.querySelector('canvas')!;
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  const camera = new PerspectiveCamera(30, 1, 0.01, 25);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 0.21;
  controls.maxDistance = 10;
  controls.autoRotateSpeed = 1.4;
  const scene = new Scene();
  const key = new DirectionalLight('ivory', 2.1);
  key.position.set(3, 5, -4);
  const rim = new DirectionalLight('aliceblue', 2.6);
  rim.position.set(-3, 3, 4);
  scene.add(key, rim, new HemisphereLight('aliceblue', 'lavender', 1.55));

  const { scene: model } = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + 'assets/models/rider_bike.glb');
  scene.add(model);
  const bike: Mesh[] = [];
  const frame = model.getObjectByName('FrameGroup')!;
  model.traverse((mesh) => {
    if (!(mesh instanceof Mesh)) return;
    const mat = mesh.material as MeshStandardMaterial;
    // The game uses strand colour channels as animation data and cloth textures as grain.
    if (mat.name === 'Rider_Hair') {
      mat.vertexColors = false;
      mat.color.set(RIDER.hairTip);
    }
    if (mat.name === 'Rider_SuitWhite' || mat.name === 'Rider_Twill' || mat.name === 'Rider_Boots') mat.map = null;
    if (mat.name.startsWith('Bike_')) mat.metalness *= 0.5;
  });
  // The pedal bones also drive the rider's boots. Keep the bones and sole meshes visible.
  frame.traverse((mesh) => {
    if (mesh instanceof Mesh && mesh.material.name.startsWith('Bike_')) bike.push(mesh);
  });

  const spin = document.querySelector<HTMLButtonElement>('#spin')!;
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-view]');
  let view: View = 'head';
  function render() { renderer.render(scene, camera); }
  function rotate(on: boolean) {
    controls.autoRotate = on;
    spin.setAttribute('aria-pressed', String(on));
    let last = performance.now();
    renderer.setAnimationLoop(on ? (now) => {
      controls.update(Math.min((now - last) / 1000, 0.1));
      last = now;
    } : null);
  }
  function frameView(next: View) {
    rotate(false);
    view = next;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    for (const part of bike) part.visible = view === 'bike';
    const { target, height, width, angle } = views[view];
    const fit = Math.min(1, canvas.clientHeight / 540);
    const distance = Math.max(height / fit, width / camera.aspect) / (2 * Math.tan(camera.fov * Math.PI / 360));
    controls.target.fromArray(target);
    camera.position.copy(controls.target).addScaledVector(new Vector3(Math.sin(angle), 0.08, -Math.cos(angle)).normalize(), distance);
    controls.update();
    render();
  }
  function resize() {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    frameView(view);
  }
  controls.addEventListener('change', render);
  controls.addEventListener('start', () => rotate(false));
  for (const button of buttons) button.onclick = () => frameView(button.dataset.view as View);
  spin.onclick = () => rotate(!controls.autoRotate);
  document.querySelector<HTMLButtonElement>('#reset')!.onclick = () => frameView(view);
  window.addEventListener('resize', resize);
  resize();
  document.querySelector('[role=status]')!.remove();
}

start().catch((error) => {
  console.error(error);
  document.querySelector('[role=status]')!.textContent = 'Could not load the rider. Check your connection and WebGL support, then reload.';
});
