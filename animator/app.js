import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

const $ = (id) => document.getElementById(id);
const canvas = $('sceneCanvas');
const viewport = $('viewport');
const statusText = $('statusText');
const loader = new GLTFLoader();
const exporter = new GLTFExporter();

let renderer, scene, camera, controls, grid, axes, modelRoot, mixer, clock;
let activeAnimations = [];
let activeAction = null;
let currentClip = null;
let currentFileName = 'hershele-model';
let skeletonHelpers = [];
let toastTimer;

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function setStatus(message) { statusText.textContent = message; }

function initScene() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x18212d);
  camera = new THREE.PerspectiveCamera(42, 1, 0.01, 10000);
  camera.position.set(3.4, 2.5, 4.2);
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  // Direct camera controls: no inertia, damping, or post-release motion.
  const target = new THREE.Vector3(0, 1, 0);
  const spherical = new THREE.Spherical();
  let dragPointer = null;
  let lastX = 0, lastY = 0;
  const syncSpherical = () => spherical.setFromVector3(camera.position.clone().sub(target));
  const applyCamera = () => {
    camera.position.copy(new THREE.Vector3().setFromSpherical(spherical).add(target));
    camera.lookAt(target);
  };
  controls = {
    target,
    update() { camera.lookAt(target); }
  };
  syncSpherical();
  renderer.domElement.style.touchAction = 'none';
  renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragPointer = event.pointerId;
    lastX = event.clientX;
    lastY = event.clientY;
    syncSpherical();
    renderer.domElement.setPointerCapture(event.pointerId);
  });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (dragPointer !== event.pointerId) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    spherical.theta -= dx * 0.006;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi - dy * 0.006, 0.05, Math.PI - 0.05);
    applyCamera();
  });
  const endDrag = (event) => {
    if (dragPointer !== event.pointerId) return;
    dragPointer = null;
  };
  renderer.domElement.addEventListener('pointerup', endDrag);
  renderer.domElement.addEventListener('pointercancel', endDrag);
  renderer.domElement.addEventListener('lostpointercapture', endDrag);
  renderer.domElement.addEventListener('wheel', (event) => {
    event.preventDefault();
    syncSpherical();
    spherical.radius = THREE.MathUtils.clamp(spherical.radius * (1 + event.deltaY * 0.001), 0.2, 5000);
    applyCamera();
  }, { passive: false });
  camera.lookAt(target);
  scene.add(new THREE.HemisphereLight(0xdceaff, 0x344052, 2.0));
  const key = new THREE.DirectionalLight(0xffffff, 2.5);
  key.position.set(4, 7, 5);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x91bfff, 1.0);
  fill.position.set(-4, 2, -3);
  scene.add(fill);
  grid = new THREE.GridHelper(10, 20, 0x52667d, 0x344354);
  grid.position.y = 0;
  scene.add(grid);
  axes = new THREE.AxesHelper(1.5);
  axes.position.y = 0.015;
  scene.add(axes);
  clock = new THREE.Clock();
  resize();
  window.addEventListener('resize', resize);
  renderer.setAnimationLoop(render);
}
function resize() {
  if (!renderer) return;
  const w = Math.max(1, viewport.clientWidth);
  const h = Math.max(1, viewport.clientHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
function render() {
  const delta = Math.min(clock.getDelta(), 0.05);
  if (mixer) mixer.update(delta);
  if (controls) controls.update();
  if (renderer) renderer.render(scene, camera);
  updateTimeline();
}
function fitCamera(object) {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.1);
  const distance = maxDim * 2.35;
  camera.position.set(center.x + distance * 0.75, center.y + distance * 0.45, center.z + distance);
  camera.near = Math.max(maxDim / 1000, 0.001);
  camera.far = maxDim * 100;
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.update();
}
function clearModel() {
  if (activeAction) activeAction.stop();
  activeAction = null; currentClip = null; mixer = null; activeAnimations = [];
  if (modelRoot) {
    scene.remove(modelRoot);
    modelRoot.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        materials.forEach((m) => m.dispose());
      }
    });
  }
  skeletonHelpers.forEach((helper) => scene.remove(helper));
  skeletonHelpers = [];
  modelRoot = null;
  $('skeletonToggle').disabled = true;
  $('playAnimation').disabled = true;
  $('exportButton').disabled = true;
  $('modelCard').hidden = true;
  $('analyzeButton').disabled = true;
  $('emptyState').hidden = false;
  viewport.classList.remove('has-model');
  $('viewportHint').hidden = true;
  $('animationList').innerHTML = '<div class="empty-list">טען מודל עם הנפשות כדי להציג כאן את הקליפים שלו.</div>';
  $('clipLabel').textContent = 'אין קליפ פעיל';
  $('durationLabel').textContent = '00:00';
  $('trackProgress').style.width = '0%';
  ['meshCount','vertexCount','materialCount','boneCount'].forEach((id) => $(id).textContent = '—');
  $('modelNotice').textContent = 'עדיין לא נטען מודל. אפשר להתחיל מקובץ GLB ללא שלד.';
  $('stageTitle').textContent = 'סביבת תלת־ממד';
  setStatus('מוכן לטעינת דמות');
}
function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function collectStats(root) {
  let meshes = 0, vertices = 0, materials = new Set(), bones = 0, skinned = 0;
  root.traverse((obj) => {
    if (obj.isMesh || obj.isSkinnedMesh) {
      meshes++;
      if (obj.geometry?.attributes?.position) vertices += obj.geometry.attributes.position.count;
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      list.filter(Boolean).forEach((m) => materials.add(m));
    }
    if (obj.isBone) bones++;
    if (obj.isSkinnedMesh) skinned++;
  });
  return { meshes, vertices, materials: materials.size, bones, skinned };
}
function updateStats(root) {
  const s = collectStats(root);
  $('meshCount').textContent = s.meshes.toLocaleString('he-IL');
  $('vertexCount').textContent = s.vertices.toLocaleString('he-IL');
  $('materialCount').textContent = s.materials.toLocaleString('he-IL');
  $('boneCount').textContent = s.bones.toLocaleString('he-IL');
  $('checkMesh').textContent = s.meshes ? '✓' : '○';
  $('checkMesh').classList.toggle('done', !!s.meshes);
  $('checkSkeleton').textContent = s.bones ? '✓' : '○';
  $('checkSkeleton').classList.toggle('done', !!s.bones);
  const bounds = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  const upright = bounds.y > Math.max(bounds.x, bounds.z) * 1.15;
  $('checkPose').textContent = upright ? '✓' : '…';
  $('checkPose').classList.toggle('done', upright);
  $('modelNotice').textContent = s.bones
    ? `זוהו ${s.bones} עצמות ו-${s.skinned} רשתות מחוברות לשלד. אפשר להציג את השלד.`
    : 'המודל נטען ללא שלד. השלב הבא יהיה זיהוי מפרקים, יצירת שלד וחיבור אוטומטי לרשת.';
  $('skeletonToggle').disabled = !s.bones;
  return s;
}
function buildAnimationList(clips) {
  const list = $('animationList');
  list.innerHTML = '';
  if (!clips.length) {
    list.innerHTML = '<div class="empty-list">לא נמצאו הנפשות בקובץ. נוכל להוסיף ספריית תנועות בשלב הבא.</div>';
    return;
  }
  clips.forEach((clip, index) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'clip-item' + (index === 0 ? ' active' : '');
    const name = document.createElement('span');
    name.textContent = clip.name || `הנפשה ${index + 1}`;
    const duration = document.createElement('small');
    duration.textContent = formatTime(clip.duration);
    row.append(name, duration);
    row.addEventListener('click', () => playClip(index));
    list.append(row);
  });
}
function playClip(index) {
  const clip = activeAnimations[index];
  if (!clip || !mixer) return;
  if (activeAction) activeAction.stop();
  currentClip = clip;
  activeAction = mixer.clipAction(clip);
  activeAction.reset();
  activeAction.setLoop(THREE.LoopRepeat, Infinity);
  activeAction.play();
  activeAction.timeScale = Number($('playbackSpeed').value);
  $('playAnimation').disabled = false;
  $('playAnimation').textContent = 'Ⅱ';
  $('clipLabel').textContent = clip.name || 'הנפשה';
  $('durationLabel').textContent = formatTime(clip.duration);
  [...$('animationList').children].forEach((el, i) => el.classList.toggle('active', i === index));
}
function updateTimeline() {
  if (!currentClip || !activeAction) return;
  const duration = currentClip.duration || 1;
  const progress = (activeAction.time % duration) / duration;
  $('trackProgress').style.width = `${progress * 100}%`;
}
async function loadModel(file) {
  if (!file) return;
  const isGlb = file.name.toLowerCase().endsWith('.glb');
  if (!isGlb) { toast('נא לבחור קובץ GLB יחיד'); return; }

  $('loadingState').hidden = false;
  $('loadingState').style.display = 'flex';
  $('loadingState').innerHTML = '<span class="loader"></span><strong id="loadingMessage">קורא את קובץ GLB...</strong>';
  $('errorState').hidden = true;
  setStatus('קורא קובץ...');
  clearModel();

  try {
    const arrayBuffer = await file.arrayBuffer();
    if (!arrayBuffer || arrayBuffer.byteLength < 20) throw new Error('הקובץ ריק או קטן מדי ואינו GLB תקין.');
    const message = $('loadingMessage');
    if (message) message.textContent = 'מפענח גאומטריה וטקסטורות...';
    setStatus('מפענח מודל...');
    const gltf = await loader.parseAsync(arrayBuffer, '');
    modelRoot = gltf.scene || gltf.scenes?.[0];
    if (!modelRoot) throw new Error('לא נמצאה סצנה תלת־ממדית בקובץ.');
    scene.add(modelRoot);

    const box = new THREE.Box3().setFromObject(modelRoot);
    if (box.isEmpty()) throw new Error('הקובץ נטען, אך לא נמצאה בו גאומטריה להצגה.');
    const center = box.getCenter(new THREE.Vector3());
    modelRoot.position.x -= center.x;
    modelRoot.position.z -= center.z;
    modelRoot.position.y -= box.min.y;
    fitCamera(modelRoot);

    activeAnimations = gltf.animations || [];
    mixer = activeAnimations.length ? new THREE.AnimationMixer(modelRoot) : null;
    currentFileName = file.name.replace(/\\.(glb)$/i, '') || 'hershele-model';
    $('modelName').textContent = file.name;
    $('modelMeta').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB · נטען`;
    $('modelCard').hidden = false;
    $('emptyState').hidden = true;
    viewport.classList.add('has-model');
    $('viewportHint').hidden = false;
    $('stageTitle').textContent = file.name;
    $('exportButton').disabled = false;

    updateStats(modelRoot);
    $('analyzeButton').disabled = false;
    buildAnimationList(activeAnimations);
    $('playAnimation').disabled = !activeAnimations.length;
    $('playAnimation').textContent = '▶';
    if (activeAnimations.length) playClip(0);
    else $('clipLabel').textContent = 'לא נמצאו קליפים';

    setStatus('המודל נטען בהצלחה');
    toast('המודל נטען בהצלחה');
  } catch (error) {
    console.error('Hershele Animator GLB load error:', error);
    $('errorState').hidden = false;
    $('errorState').textContent = `טעינת המודל נכשלה: ${error?.message || error}. נסה GLB אחר או בדוק את תקינות הקובץ.`;
    setStatus('טעינת המודל נכשלה');
    toast('טעינת המודל נכשלה');
  } finally {
    $('loadingState').hidden = true;
    $('loadingState').style.display = 'none';
  }
}
async function exportModel() {
  if (!modelRoot) return;
  setStatus('מייצא GLB...');
  $('exportButton').disabled = true;
  try {
    const exportScene = new THREE.Scene();
    const clone = modelRoot.clone(true);
    exportScene.add(clone);
    const animations = activeAnimations;
    const result = await exporter.parseAsync(exportScene, { binary: true, animations, onlyVisible: true });
    const blob = new Blob([result], { type: 'model/gltf-binary' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${currentFileName}-export.glb`;
    a.click();
    URL.revokeObjectURL(url);
    setStatus('הייצוא הושלם');
    toast('קובץ GLB יוצא בהצלחה');
  } catch (error) {
    console.error(error);
    setStatus('הייצוא נכשל');
    toast(`שגיאה בייצוא: ${error.message || error}`);
  } finally {
    $('exportButton').disabled = false;
  }
}
function toggleSkeleton() {
  if (!modelRoot) return;
  const enabled = $('skeletonToggle').classList.toggle('selected');
  if (enabled) {
    modelRoot.traverse((obj) => {
      if (obj.isSkinnedMesh && obj.skeleton) {
        const helper = new THREE.SkeletonHelper(obj);
        helper.material.linewidth = 2;
        scene.add(helper);
        skeletonHelpers.push(helper);
      }
    });
  } else {
    skeletonHelpers.forEach((h) => scene.remove(h));
    skeletonHelpers = [];
  }
}
function resetCamera() { if (modelRoot) fitCamera(modelRoot); else { camera.position.set(3.4,2.5,4.2); controls.target.set(0,1,0); controls.update(); } }

$('modelFile').addEventListener('change', (e) => loadModel(e.target.files?.[0]));
$('chooseModel').addEventListener('click', () => $('modelFile').click());
$('uploadZone').addEventListener('dragover', (e) => { e.preventDefault(); $('uploadZone').classList.add('dragover'); });
$('uploadZone').addEventListener('dragleave', () => $('uploadZone').classList.remove('dragover'));
$('uploadZone').addEventListener('drop', (e) => {
  e.preventDefault(); $('uploadZone').classList.remove('dragover');
  const file = e.dataTransfer.files?.[0]; if (file) loadModel(file);
});
$('removeModel').addEventListener('click', clearModel);
$('exportButton').addEventListener('click', exportModel);
$('resetView').addEventListener('click', resetCamera);
$('gridToggle').addEventListener('click', () => { grid.visible = !grid.visible; $('gridToggle').classList.toggle('selected', grid.visible); });
$('axesToggle').addEventListener('click', () => { axes.visible = !axes.visible; $('axesToggle').classList.toggle('selected', axes.visible); });
$('skeletonToggle').addEventListener('click', toggleSkeleton);
$('analyzeButton').addEventListener('click', () => { if (modelRoot) { updateStats(modelRoot); toast('בדיקת המודל הושלמה'); } });
$('playAnimation').addEventListener('click', () => {
  if (!activeAction) return;
  if (activeAction.paused) { activeAction.paused = false; $('playAnimation').textContent = 'Ⅱ'; }
  else { activeAction.paused = true; $('playAnimation').textContent = '▶'; }
});
$('stopAnimation').addEventListener('click', () => {
  if (activeAction) activeAction.stop();
  activeAction = null;
  if (mixer && currentClip) mixer.setTime(0);
  $('playAnimation').textContent = '▶';
  $('trackProgress').style.width = '0%';
});
$('playbackSpeed').addEventListener('change', () => { if (activeAction) activeAction.timeScale = Number($('playbackSpeed').value); });
document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b === button));
  document.querySelectorAll('.tool-panel').forEach((p) => p.classList.toggle('active', p.id === button.dataset.panel));
}));
$('analyzeButton').disabled = true;

initScene();
