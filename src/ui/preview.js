import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LAYERS } from '../build/world.js';
import { sceneMeshes } from '../build/meshes.js';
import { textureCanvas } from '../build/textures.js';

export class Preview {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xb9cfe3);
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.5, 60000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    const sun = new THREE.DirectionalLight(0xfff3e0, 2.4);
    sun.position.set(-0.6, 1, 0.5);
    this.scene.add(sun, new THREE.HemisphereLight(0xcfe3ff, 0x4a4030, 1.1));
    this.root = new THREE.Group();
    this.root.rotation.x = -Math.PI / 2;
    this.scene.add(this.root);
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (!this.visible) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  set visible(v) { this._visible = v; if (v) this.resize(); }
  get visible() { return this._visible; }

  clear() {
    this.root.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose?.(); o.material?.dispose?.(); });
    this.root.clear();
  }

  show(world, satellite) {
    this.clear();
    this.root.add(this.terrain(world, satellite));
    const mats = new Map();
    const material = (name) => {
      if (!mats.has(name)) {
        const tex = new THREE.CanvasTexture(textureCanvas(name));
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        const water = name === 'water';
        mats.set(name, new THREE.MeshLambertMaterial({
          map: tex, transparent: water, opacity: water ? 0.85 : 1,
          polygonOffset: name === 'road_marking', polygonOffsetFactor: -2,
          side: name === 'wire' ? THREE.DoubleSide : THREE.FrontSide,
          emissive: name === 'lamp_glow' ? new THREE.Color(0x997744) : new THREE.Color(0),
        }));
      }
      return mats.get(name);
    };
    for (const m of sceneMeshes(world)) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
      g.setIndex(new THREE.BufferAttribute(m.indices, 1));
      this.root.add(new THREE.Mesh(g, material(m.material)));
    }
    if (world.route) {
      const p = new Float32Array(world.route.pts.length * 3);
      world.route.pts.forEach((q, i) => { p[3 * i] = q[0]; p[3 * i + 1] = q[1]; p[3 * i + 2] = q[2] + 0.5; });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      this.root.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xe5484d })));
    }
    const s = world.spawn;
    const marker = new THREE.Mesh(new THREE.ConeGeometry(2, 6, 12), new THREE.MeshBasicMaterial({ color: 0xff4d2e }));
    marker.rotation.x = -Math.PI / 2;
    marker.position.set(s.pos[0], s.pos[1], s.pos[2] + 8);
    this.root.add(marker);
    const target = new THREE.Vector3(s.pos[0], s.pos[2], -s.pos[1]);
    this.controls.target.copy(target);
    const size = Math.max(world.width, world.height);
    const d = Math.min(size * 0.35, 700);
    this.camera.position.set(target.x - s.dir[0] * d * 0.6, target.y + d * 0.45, target.z + s.dir[1] * d * 0.6);
    this.camera.far = size * 4;
    this.camera.updateProjectionMatrix();
    this.scene.fog = new THREE.Fog(0xb9cfe3, Math.min(size, 4000) * 0.6, Math.min(size, 4000) * 2.5);
  }

  terrain(world, satellite) {
    const { heights, layers, grid, mask } = world;
    const { Nx, Ny } = grid;
    const step = Math.max(1, Math.ceil(Math.max(Nx, Ny) / 900));
    const Mx = Math.floor((Nx - 1) / step) + 1, My = Math.floor((Ny - 1) / step) + 1;
    const pos = new Float32Array(Mx * My * 3), col = new Float32Array(Mx * My * 3), uv = new Float32Array(Mx * My * 2);
    for (let J = 0; J < My; J++) {
      for (let I = 0; I < Mx; I++) {
        const k = J * step * Nx + I * step, v = J * Mx + I;
        pos[3 * v] = grid.x0 + I * step * grid.cell;
        pos[3 * v + 1] = grid.y0 + J * step * grid.cell;
        pos[3 * v + 2] = heights[k] - 0.15;
        const c = LAYERS[layers[k]].color;
        const dim = mask && !mask[k] ? 0.45 : 1;
        col[3 * v] = (c[0] / 255) ** 2.2 * dim; col[3 * v + 1] = (c[1] / 255) ** 2.2 * dim; col[3 * v + 2] = (c[2] / 255) ** 2.2 * dim;
        uv[2 * v] = (pos[3 * v] + grid.hx) / grid.width;
        uv[2 * v + 1] = (pos[3 * v + 1] + grid.hy) / grid.height;
      }
    }
    const idx = new Uint32Array((Mx - 1) * (My - 1) * 6);
    let t = 0;
    for (let J = 0; J < My - 1; J++) for (let I = 0; I < Mx - 1; I++) {
      const a = J * Mx + I, b = a + 1, c = a + Mx + 1, d = a + Mx;
      idx[t++] = a; idx[t++] = b; idx[t++] = c; idx[t++] = a; idx[t++] = c; idx[t++] = d;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    let mat;
    if (satellite) {
      const tex = new THREE.CanvasTexture(satellite);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      mat = new THREE.MeshLambertMaterial({ map: tex });
    } else {
      mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    }
    return new THREE.Mesh(g, mat);
  }
}
