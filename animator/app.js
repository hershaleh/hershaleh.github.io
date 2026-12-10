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
let morphControls = [];
let rigBonesByName = new Map();
let rigJointPositions = new Map();
let rigBounds = null;
let selectedRigJoint = null;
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
  updateJointMarkers();
  updateTimeline();
}
function updateJointMarkers() {
  const host = $('jointMarkers');
  if (!host || !camera || !viewport) return;
  const width = viewport.clientWidth, height = viewport.clientHeight;
  if (modelRoot) modelRoot.updateMatrixWorld(true);
  host.querySelectorAll('.model-joint-marker').forEach(button => {
    const name = button.dataset.joint;
    const bones = rigBonesByName.get(name) || [];
    if (!modelRoot || !bones.length || !button.isConnected) { button.hidden = true; return; }
    const point = new THREE.Vector3();
    bones[0].getWorldPosition(point);
    point.project(camera);
    const visible = point.z > -1 && point.z < 1 && Math.abs(point.x) <= 1.08 && Math.abs(point.y) <= 1.08;
    button.hidden = !visible;
    if (visible) {
      button.style.left = ((point.x * 0.5 + 0.5) * width) + 'px';
      button.style.top = ((-point.y * 0.5 + 0.5) * height) + 'px';
    }
  });
}
function fitCamera(object) {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.1);
  const rigView = document.querySelector('.app-shell')?.classList.contains('rig-view');
  // The mesh is never scaled: only the camera distance and viewing angle change.
  const distance = maxDim * (rigView ? 1.9 : 2.35);
  const angleX = rigView ? 0.58 : 0.75;
  const angleY = rigView ? 0.34 : 0.45;
  camera.position.set(center.x + distance * angleX, center.y + distance * angleY, center.z + distance);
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
  rigBonesByName = new Map(); rigJointPositions = new Map(); rigBounds = null; selectedRigJoint = null;
  renderRigEditor();
  $('skeletonToggle').disabled = true;
  $('playAnimation').disabled = true;
  $('exportButton').disabled = true;
  $('modelCard').hidden = true;
  $('createFaceMorphs').disabled = true;
  $('analyzeButton').disabled = true;
  $('autoRigButton').disabled = true;
  $('autoRigButton').hidden = false;
  $('emptyState').hidden = false;
  viewport.classList.remove('has-model');
  $('viewportHint').hidden = true;
  $('animationList').innerHTML = '<div class="empty-list">טען מודל עם הנפשות כדי להציג כאן את הקליפים שלו.</div>';
  $('clipLabel').textContent = 'אין קליפ פעיל';
  $('durationLabel').textContent = '00:00';
  $('trackProgress').style.width = '0%';
  ['meshCount','vertexCount','materialCount','boneCount'].forEach((id) => $(id).textContent = '—');
  $('modelNotice').textContent = 'עדיין לא נטען מודל. אפשר להתחיל מקובץ GLB ללא שלד.';
  renderMorphControls();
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
  $('autoRigButton').hidden = !!(s.bones || s.skinned);
  $('autoRigButton').disabled = !s.meshes || !!(s.bones || s.skinned);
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
  $('loadingState').innerHTML = `<span class="loader"></span><strong id="loadingMessage">מתחיל לקרוא: ${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB</strong>`;
  $('errorState').hidden = true;
  setStatus('קורא קובץ...');

  try {
    const arrayBuffer = await file.arrayBuffer();
    if (!arrayBuffer || arrayBuffer.byteLength < 20) throw new Error('הקובץ ריק או קטן מדי ואינו GLB תקין.');

    const message = $('loadingMessage');
    if (message) message.textContent = 'הקובץ נקרא. מנקה מודל קודם...';
    setStatus('הקובץ נקרא; מכין את סביבת העבודה...');
    clearModel();

    if (message) message.textContent = 'הקובץ נקרא. מפענח גאומטריה וטקסטורות...';
    setStatus('מפענח מודל...');

    // Let the browser paint the updated status before the CPU-heavy GLB parse begins.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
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

    const stats = updateStats(modelRoot);
    $('createFaceMorphs').disabled = false;
    renderMorphControls();
    if (stats.bones) discoverExistingRig();
    $('analyzeButton').disabled = false;
    $('autoRigButton').disabled = stats.bones > 0;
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
function autoRigModel() {
  if (!modelRoot) return;
  const stats = collectStats(modelRoot);
  if (stats.bones || stats.skinned) {
    toast('במודל כבר קיים שלד. לא נחליף אותו.');
    return;
  }
  const worldBox = new THREE.Box3().setFromObject(modelRoot);
  if (worldBox.isEmpty()) { toast('לא נמצאה גאומטריה מתאימה'); return; }
  const size = worldBox.getSize(new THREE.Vector3());
  if (size.y <= Math.max(size.x, size.z) * 1.08) {
    toast('המודל אינו נראה זקוף מספיק לשלד אוטומטי');
    return;
  }
  const x = worldBox.min.x, y = worldBox.min.y, z = worldBox.min.z;
  const w = size.x, h = size.y, d = size.z;
  const midX = x + w * 0.5, midZ = z + d * 0.5;
  const P = (px, py, pz) => new THREE.Vector3(px, py, pz);
  const joints = [
    {name:'Hips',p:P(midX,y+h*.52,midZ),parent:-1},
    {name:'Spine',p:P(midX,y+h*.62,midZ),parent:0},
    {name:'Chest',p:P(midX,y+h*.72,midZ),parent:1},
    {name:'Neck',p:P(midX,y+h*.84,midZ),parent:2},
    {name:'Head',p:P(midX,y+h*.94,midZ),parent:3},
    {name:'LeftShoulder',p:P(midX-w*.13,y+h*.76,midZ),parent:2},
    {name:'LeftUpperArm',p:P(midX-w*.27,y+h*.74,midZ),parent:5},
    {name:'LeftForeArm',p:P(midX-w*.40,y+h*.70,midZ),parent:6},
    {name:'LeftHand',p:P(midX-w*.49,y+h*.68,midZ),parent:7},
    {name:'RightShoulder',p:P(midX+w*.13,y+h*.76,midZ),parent:2},
    {name:'RightUpperArm',p:P(midX+w*.27,y+h*.74,midZ),parent:9},
    {name:'RightForeArm',p:P(midX+w*.40,y+h*.70,midZ),parent:10},
    {name:'RightHand',p:P(midX+w*.49,y+h*.68,midZ),parent:11},
    {name:'LeftUpperLeg',p:P(midX-w*.10,y+h*.39,midZ),parent:0},
    {name:'LeftLowerLeg',p:P(midX-w*.10,y+h*.19,midZ),parent:13},
    {name:'LeftFoot',p:P(midX-w*.10,y+h*.035,midZ+d*.09),parent:14},
    {name:'RightUpperLeg',p:P(midX+w*.10,y+h*.39,midZ),parent:0},
    {name:'RightLowerLeg',p:P(midX+w*.10,y+h*.19,midZ),parent:16},
    {name:'RightFoot',p:P(midX+w*.10,y+h*.035,midZ+d*.09),parent:17}
  ];
  // Add finger chains and toe joints to the base body rig.
  const fingerNames = ['Thumb','Index','Middle','Ring','Pinky'];
  const fingerSpread = [-0.30,-0.12,0,0.14,0.28];
  [[8,-1],[12,1]].forEach(([handIndex,side]) => {
    fingerNames.forEach((finger, fi) => {
      let parent = handIndex;
      const base = joints[handIndex].p.clone();
      for (let segment = 1; segment <= 3; segment++) {
        const length = w * (fi === 0 ? 0.032 : 0.042);
        const p = P(
          base.x + side * length * segment,
          base.y + fingerSpread[fi] * w * 0.10 * segment,
          base.z + (fi === 0 ? d * 0.035 * segment : 0)
        );
        const index = joints.length;
        joints.push({name:`${side < 0 ? 'Left' : 'Right'}${finger}${segment}`,p,parent});
        parent = index;
      }
    });
  });
  [[15,-1],[18,1]].forEach(([footIndex,side]) => {
    let parent = footIndex;
    for (let segment = 1; segment <= 2; segment++) {
      const index = joints.length;
      joints.push({name:`${side < 0 ? 'Left' : 'Right'}Toe${segment}`,p:P(joints[footIndex].p.x,joints[footIndex].p.y,joints[footIndex].p.z+d*.055*segment),parent});
      parent = index;
    }
  });
  const meshes = [];
  modelRoot.traverse(obj => { if (obj.isMesh && !obj.isSkinnedMesh && obj.geometry?.attributes?.position) meshes.push(obj); });
  if (!meshes.length) { toast('לא נמצאו רשתות שאפשר לחבר לשלד'); return; }
  let converted = 0;
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const inverse = mesh.matrixWorld.clone().invert();
    const geometry = mesh.geometry.clone();
    const positions = geometry.attributes.position;
    const skinIndices = new Uint16Array(positions.count * 4);
    const skinWeights = new Float32Array(positions.count * 4);
    const worldPoint = new THREE.Vector3();
    const parent = mesh.parent;
    if (!parent) continue;
    const skinned = new THREE.SkinnedMesh(geometry, mesh.material);
    skinned.name = mesh.name || 'RiggedMesh';
    skinned.position.copy(mesh.position);
    skinned.quaternion.copy(mesh.quaternion);
    skinned.scale.copy(mesh.scale);
    skinned.visible = mesh.visible;
    skinned.castShadow = mesh.castShadow;
    skinned.receiveShadow = mesh.receiveShadow;
    skinned.frustumCulled = mesh.frustumCulled;
    skinned.renderOrder = mesh.renderOrder;
    parent.add(skinned);
    const bones = joints.map(() => new THREE.Bone());
    bones.forEach((bone, i) => {
      bone.name = joints[i].name;
      const local = joints[i].p.clone().applyMatrix4(inverse);
      if (joints[i].parent < 0) {
        skinned.add(bone);
        bone.position.copy(local);
      } else {
        const parentLocal = joints[joints[i].parent].p.clone().applyMatrix4(inverse);
        bone.position.copy(local.sub(parentLocal));
        bones[joints[i].parent].add(bone);
      }
    });
    const skeleton = new THREE.Skeleton(bones);
    skinned.bind(skeleton);
    // Bind each vertex to the closest bone segment, not to four unrelated
    // nearby joints. Inverse-distance weighting across the whole skeleton
    // causes severe stretching and collapsing on ordinary character meshes.
    const segmentStart = new THREE.Vector3();
    const segmentEnd = new THREE.Vector3();
    const segment = new THREE.Vector3();
    const closest = new THREE.Vector3();
    for (let v = 0; v < positions.count; v++) {
      worldPoint.fromBufferAttribute(positions, v).applyMatrix4(mesh.matrixWorld);
      let bestDistance = Infinity;
      let bestParent = 0;
      let bestChild = 0;
      let bestT = 0;
      for (let child = 1; child < joints.length; child++) {
        const parentIndex = joints[child].parent;
        if (parentIndex < 0) continue;
        segmentStart.copy(joints[parentIndex].p);
        segmentEnd.copy(joints[child].p);
        segment.subVectors(segmentEnd, segmentStart);
        const lengthSq = segment.lengthSq();
        const t = lengthSq > 1e-12
          ? THREE.MathUtils.clamp(worldPoint.clone().sub(segmentStart).dot(segment) / lengthSq, 0, 1)
          : 0;
        closest.copy(segment).multiplyScalar(t).add(segmentStart);
        const distance = worldPoint.distanceToSquared(closest);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestParent = parentIndex;
          bestChild = child;
          bestT = t;
        }
      }
      skinIndices[v*4] = bestParent;
      skinIndices[v*4+1] = bestChild;
      skinWeights[v*4] = 1 - bestT;
      skinWeights[v*4+1] = bestT;
    }
    geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(skinIndices,4));
    geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(skinWeights,4));
    skinned.normalizeSkinWeights();
    for (const child of [...mesh.children]) skinned.add(child);
    parent.remove(mesh);
    converted++;
  }
  if (!converted) { toast('לא ניתן היה לחבר את הרשתות לשלד'); return; }
  modelRoot.updateMatrixWorld(true);
  rigBounds = worldBox.clone();
  rigJointPositions = new Map(joints.map(j => [j.name, j.p.clone()]));
  rigBonesByName = new Map();
  modelRoot.traverse(obj => {
    if (obj.isSkinnedMesh && obj.skeleton) obj.skeleton.bones.forEach(bone => {
      if (!rigBonesByName.has(bone.name)) rigBonesByName.set(bone.name, []);
      rigBonesByName.get(bone.name).push(bone);
    });
  });
  $('skeletonToggle').disabled = false;
  skeletonHelpers.forEach(helper => scene.remove(helper));
  skeletonHelpers = [];
  modelRoot.updateMatrixWorld(true);

  // Display the generated rig immediately, with an always-visible overlay.
  modelRoot.traverse((obj) => {
    if (obj.isSkinnedMesh && obj.skeleton) {
      const helper = new THREE.SkeletonHelper(obj);
      helper.material.color.set(0xff8a24);
      helper.material.depthTest = false;
      helper.material.depthWrite = false;
      helper.material.transparent = true;
      helper.material.opacity = 1;
      helper.material.linewidth = 3;
      helper.renderOrder = 999;
      scene.add(helper);
      skeletonHelpers.push(helper);
    }
  });
  $('skeletonToggle').classList.toggle('selected', skeletonHelpers.length > 0);

  updateStats(modelRoot);
  renderRigEditor();
  $('modelNotice').textContent = `נוצר שלד ניסיוני בן ${joints.length} עצמות, כולל אצבעות ובהונות. אפשר לבחור מפרק ולכוונן את מיקומו. החיבור האוטומטי עדיין עשוי לדרוש תיקון ידני.`;
  $('exportButton').disabled = false;
  toast(`נוצר שלד בסיסי וחוברו ${converted} רשתות`);
}

function discoverExistingRig() {
  if (!modelRoot) return;
  rigBounds = new THREE.Box3().setFromObject(modelRoot);
  rigBonesByName = new Map();
  rigJointPositions = new Map();
  modelRoot.updateMatrixWorld(true);
  modelRoot.traverse(obj => {
    if (!obj.isSkinnedMesh || !obj.skeleton) return;
    obj.skeleton.bones.forEach(bone => {
      if (!rigBonesByName.has(bone.name)) {
        rigBonesByName.set(bone.name, []);
        const position = new THREE.Vector3();
        bone.getWorldPosition(position);
        rigJointPositions.set(bone.name, position);
      }
      rigBonesByName.get(bone.name).push(bone);
    });
  });
  renderRigEditor();
}
function jointPart(name, point) {
  const n = name.toLowerCase();
  if (/head|neck|jaw|eye/.test(n)) return 'head';
  if (/shoulder|clavicle|upperarm|forearm|upperarm|arm|elbow/.test(n)) return 'arm';
  if (/wrist|hand|finger|thumb|index|middle|ring|pinky/.test(n)) return 'hand';
  if (/hip|pelvis|spine|chest|torso/.test(n)) return 'torso';
  if (/upperleg|thigh/.test(n)) return 'thigh';
  if (/lowerleg|calf|knee/.test(n)) return 'knee';
  if (/foot|ankle|toe/.test(n)) return 'foot';
  const y = rigBounds ? (point.y-rigBounds.min.y)/Math.max(rigBounds.max.y-rigBounds.min.y,0.001) : 0.5;
  return y > 0.82 ? 'head' : y > 0.58 ? 'torso' : y > 0.36 ? 'thigh' : 'knee';
}
function jointLabel(name) {
  const n = name.toLowerCase();
  const side = /left|_l\b|\.l\b/.test(n) ? 'שמאל' : /right|_r\b|\.r\b/.test(n) ? 'ימין' : '';
  let part = jointPart(name, rigJointPositions.get(name) || new THREE.Vector3());
  const labels = {head:'ראש וצוואר',arm:'כתף וזרוע',hand:'אמה וכף יד',torso:'מרכז הגוף',thigh:'ירך',knee:'ברך ושוק',foot:'כף רגל'};
  return (labels[part] || 'מפרק') + (side ? ' · ' + side : '');
}
function renderRigEditor() {
  const list = $('jointList');
  const svg = $('rigMap');
  const markers = $('jointMarkers');
  if (!list || !svg) return;
  list.innerHTML = '';
  svg.querySelectorAll('.joint-marker').forEach(node => node.remove());
  if (markers) markers.innerHTML = '';
  const names = [...rigJointPositions.keys()];
  if (!modelRoot || !names.length || !rigBounds) {
    list.innerHTML = '<div class="empty-list">לאחר יצירת שלד, נקודות המפרקים יופיעו כאן.</div>';
    $('jointX').disabled = $('jointY').disabled = $('jointZ').disabled = true;
    $('jointSelection').textContent = 'אין מפרק נבחר';
    $('referenceLabel').textContent = 'בחר נקודה על הדמות כדי לראות את האזור המתאים';
    $('rigReferenceSection').hidden = true;
    $('rigMapWrap').dataset.focus = '';
    return;
  }
  names.forEach(name => {
    const point = rigJointPositions.get(name);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'joint-choice' + (name === selectedRigJoint ? ' active' : '');
    button.textContent = name.replace(/([A-Z])/g,' $1').trim();
    button.addEventListener('click', () => selectRigJoint(name));
    list.append(button);
    // Keep the 3D view uncluttered: show the main body landmarks, not every finger segment.
    const isFineDetail = /thumb|index|middle|ring|pinky|toe[12]/i.test(name);
    if (markers && !isFineDetail) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'model-joint-marker' + (name === selectedRigJoint ? ' active' : '');
      dot.dataset.joint = name;
      dot.title = jointLabel(name);
      dot.setAttribute('aria-label', 'בחירת ' + jointLabel(name));
      dot.addEventListener('click', event => { event.stopPropagation(); selectRigJoint(name); });
      dot.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        selectRigJoint(name);
        beginJointDrag(event, dot, name);
      });
      markers.append(dot);
    }
    const marker = document.createElementNS('http://www.w3.org/2000/svg','circle');
    marker.setAttribute('class','joint-marker' + (name === selectedRigJoint ? ' active' : ''));
    marker.setAttribute('cx', String(90 + ((point.x-rigBounds.min.x)/Math.max(rigBounds.max.x-rigBounds.min.x,0.001))*100));
    marker.setAttribute('cy', String(22 + (1-(point.y-rigBounds.min.y)/Math.max(rigBounds.max.y-rigBounds.min.y,0.001))*246));
    marker.setAttribute('r', name === selectedRigJoint ? '5.5' : '3.8');
    marker.setAttribute('data-joint',name);
    marker.addEventListener('click', () => selectRigJoint(name));
    svg.append(marker);
  });
  if (!selectedRigJoint || !rigJointPositions.has(selectedRigJoint)) selectedRigJoint = names[0];
  selectRigJoint(selectedRigJoint);
}
function selectRigJoint(name) {
  if (!rigJointPositions.has(name)) return;
  selectedRigJoint = name;
  const p = rigJointPositions.get(name);
  $('jointSelection').textContent = name.replace(/([A-Z])/g,' $1').trim();
  const part = jointPart(name, p);
  $('rigMapWrap').dataset.focus = part;
  $('referenceLabel').textContent = jointLabel(name);
  $('rigReferenceSection').hidden = false;
  $('jointGuideText').textContent = 'המפרק ' + jointLabel(name) + ' מסומן כעת בכתום על הדמות. גרור את הנקודה בתצוגה התלת־ממדית כדי להזיז אותה.';
  const span = rigBounds ? rigBounds.getSize(new THREE.Vector3()) : new THREE.Vector3(1,1,1);
  [['jointX',p.x,rigBounds?.min.x,rigBounds?.max.x],['jointY',p.y,rigBounds?.min.y,rigBounds?.max.y],['jointZ',p.z,rigBounds?.min.z,rigBounds?.max.z]].forEach(([id,value,low,high]) => {
    const input = $(id); input.disabled = false;
    const pad = Math.max((high-low)*0.15,0.02);
    input.min = String(low-pad); input.max = String(high+pad); input.step = String(Math.max(span.length()*0.002,0.001)); input.value = String(value);
  });
  document.querySelectorAll('.joint-choice').forEach(button => button.classList.toggle('active',button.textContent === $('jointSelection').textContent));
  document.querySelectorAll('.joint-marker').forEach(marker => marker.classList.toggle('active',marker.dataset.joint === name));
  document.querySelectorAll('.model-joint-marker').forEach(marker => marker.classList.toggle('active',marker.dataset.joint === name));
}
function applyJointPosition(p) {
  if (!selectedRigJoint || !rigBounds || !modelRoot) return;
  rigJointPositions.set(selectedRigJoint,p.clone());
  const bones = rigBonesByName.get(selectedRigJoint) || [];
  bones.forEach(bone => {
    bone.parent.updateWorldMatrix(true,false);
    bone.position.copy(bone.parent.worldToLocal(p.clone()));
  });
  modelRoot.updateMatrixWorld(true);
  skeletonHelpers.forEach(helper => helper.update());
  [['jointX',p.x],['jointY',p.y],['jointZ',p.z]].forEach(([id,value]) => { $(id).value=String(value); });
  const marker = document.querySelector('.joint-marker[data-joint="'+CSS.escape(selectedRigJoint)+'"]');
  if (marker) {
    marker.setAttribute('cx',String(90+((p.x-rigBounds.min.x)/Math.max(rigBounds.max.x-rigBounds.min.x,0.001))*100));
    marker.setAttribute('cy',String(22+(1-(p.y-rigBounds.min.y)/Math.max(rigBounds.max.y-rigBounds.min.y,0.001))*246));
  }
  updateJointMarkers();
}
function updateSelectedJoint() {
  if (!selectedRigJoint || !rigBounds) return;
  applyJointPosition(new THREE.Vector3(Number($('jointX').value),Number($('jointY').value),Number($('jointZ').value)));
}
function beginJointDrag(downEvent, marker, name) {
  if (!camera || !renderer || !rigBonesByName.has(name)) return;
  const bone = (rigBonesByName.get(name) || [])[0];
  if (!bone?.parent) return;

  const start = new THREE.Vector3();
  bone.getWorldPosition(start);
  const planeNormal = new THREE.Vector3();
  camera.getWorldDirection(planeNormal);
  const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, start);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const pointerId = downEvent.pointerId;
  let moved = false;

  // Listen on window, not on the moving marker. The marker is repositioned every
  // render frame, so pointer capture on that element can otherwise lose the drag.
  const move = (event) => {
    if (event.pointerId !== pointerId) return;
    const rect = viewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(pointer, camera);
    const next = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(dragPlane, next)) {
      moved = true;
      applyJointPosition(next);
    }
    event.preventDefault();
  };
  const finish = (event) => {
    if (event.pointerId !== pointerId) return;
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', finish, true);
    window.removeEventListener('pointercancel', finish, true);
    if (moved) marker.dataset.dragged = 'true';
  };

  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', finish, true);
  window.addEventListener('pointercancel', finish, true);
}
function renderMorphControls() {
  const host = $('morphControls');
  if (!host) return;
  morphControls = [];
  host.innerHTML = '';
  if (!modelRoot) {
    host.innerHTML = '<div class="empty-list">טען דמות כדי לבדוק אם קיימות בה הבעות פנים.</div>';
    $('resetMorphs').disabled = true;
    return;
  }
  const found = new Map();
  modelRoot.traverse((mesh) => {
    if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
    Object.entries(mesh.morphTargetDictionary).forEach(([name, index]) => {
      if (!found.has(name)) found.set(name, []);
      found.get(name).push({ mesh, index });
    });
  });
  if (!found.size) {
    host.innerHTML = '<div class="notice notice-warn">במודל הזה לא נמצאו ערוצי Morph Targets (הבעות מוכנות). לכן אי אפשר לשנות כרגע חיוך או עפעפיים באמצעות המחוונים. נצטרך להוסיף למודל מבנה פנים תומך או להשתמש בדמות עם הבעות מובנות.</div>';
    $('resetMorphs').disabled = true;
    return;
  }
  const friendly = (name) => ({
    smile:'חיוך', happy:'שמחה', blink:'מצמוץ', blinkleft:'מצמוץ עין שמאל',
    blinkright:'מצמוץ עין ימין', jawopen:'פתיחת פה', mouthopen:'פתיחת פה',
    browdown:'הורדת גבות', browup:'הרמת גבות', frown:'הבעת רצינות'
  }[name.toLowerCase().replace(/[ _.-]/g,'')] || name);
  found.forEach((targets, name) => {
    const row = document.createElement('label');
    row.className = 'morph-row';
    const heading = document.createElement('span');
    heading.className = 'morph-heading';
    const title = document.createElement('strong');
    title.textContent = friendly(name);
    const value = document.createElement('output');
    value.textContent = '0%';
    heading.append(title, value);
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.01';
    slider.value = '0';
    slider.setAttribute('aria-label', friendly(name));
    slider.addEventListener('input', () => {
      const amount = Number(slider.value);
      targets.forEach(({mesh,index}) => { mesh.morphTargetInfluences[index] = amount; });
      value.textContent = Math.round(amount * 100) + '%';
    });
    row.append(heading, slider);
    host.append(row);
    morphControls.push({targets, slider});
  });
  $('resetMorphs').disabled = false;
}
function createProceduralFaceMorphs() {
  if (!modelRoot) return;
  const box = new THREE.Box3().setFromObject(modelRoot);
  const size = box.getSize(new THREE.Vector3());
  const headMinY = box.min.y + size.y * 0.76;
  const headCenterY = box.min.y + size.y * 0.88;
  const headWidth = size.x * 0.30;
  const headHeight = size.y * 0.20;
  const created = [];
  modelRoot.updateMatrixWorld(true);
  modelRoot.traverse(mesh => {
    if (!mesh.isMesh || mesh.morphTargetDictionary || !mesh.geometry?.attributes?.position) return;
    const geometry = mesh.geometry;
    const positions = geometry.attributes.position;
    const meshBox = new THREE.Box3().setFromObject(mesh);
    if (meshBox.max.y < headMinY || meshBox.min.y > box.max.y) return;
    const inverse = mesh.matrixWorld.clone().invert();
    const base = positions.array;
    const targets = [
      {name:'חיוך (אוטומטי)',kind:'smile'},
      {name:'מצמוץ (אוטומטי)',kind:'blink'},
      {name:'פתיחת פה (אוטומטי)',kind:'mouth'},
      {name:'הרמת גבות (אוטומטי)',kind:'brows'}
    ];
    const morphs = [];
    targets.forEach(target => {
      const values = new Float32Array(base.length);
      const world = new THREE.Vector3();
      for (let i=0;i<positions.count;i++) {
        world.fromBufferAttribute(positions,i).applyMatrix4(mesh.matrixWorld);
        const nx = (world.x - (box.min.x+box.max.x)/2) / Math.max(headWidth,0.001);
        const ny = (world.y - headCenterY) / Math.max(headHeight,0.001);
        const front = world.z > (box.min.z+box.max.z)/2;
        let dx=0,dy=0,dz=0;
        if (front && Math.abs(nx)<1.05 && world.y>headMinY) {
          if (target.kind==='smile' && ny>-0.55 && ny<0.05 && Math.abs(nx)>0.12 && Math.abs(nx)<0.8) { dy=Math.abs(nx)*size.y*0.012; dz=size.z*0.006; }
          if (target.kind==='blink' && ny>0.12 && ny<0.62 && Math.abs(nx)>0.12 && Math.abs(nx)<0.62) { dy=(ny>0.37?-1:1)*size.y*0.012; }
          if (target.kind==='mouth' && ny>-0.72 && ny<-0.35 && Math.abs(nx)<0.30) { dy=(ny>-0.53?1:-1)*size.y*0.025; dz=size.z*0.012; }
          if (target.kind==='brows' && ny>0.48 && ny<0.9 && Math.abs(nx)>0.12 && Math.abs(nx)<0.65) { dy=size.y*0.018; }
        }
        const localBase = new THREE.Vector3(base[i*3],base[i*3+1],base[i*3+2]);
        const worldDelta = new THREE.Vector3(dx,dy,dz);
        const linearInverse = inverse.clone(); linearInverse.setPosition(0,0,0);
        const localDelta = worldDelta.applyMatrix4(linearInverse);
        values[i*3]=localBase.x+localDelta.x;
        values[i*3+1]=localBase.y+localDelta.y;
        values[i*3+2]=localBase.z+localDelta.z;
      }
      morphs.push({name:target.name,attribute:new THREE.Float32BufferAttribute(values,3)});
    });
    morphs.forEach(m => {
      if (!geometry.morphAttributes.position) geometry.morphAttributes.position=[];
      geometry.morphAttributes.position.push(m.attribute);
    });
    mesh.updateMorphTargets();
    created.push(mesh);
  });
  if (!created.length) {
    toast('לא נמצאה רשת פנים מתאימה בחלק העליון של הדמות. אפשר לנסות מודל שבו הראש הוא רשת נפרדת וצפופה.');
    return;
  }
  renderMorphControls();
  toast('נוצרו ערוצי הבעה ניסיוניים. התוצאה תלויה בכיוון הפנים וברמת הפירוט של הרשת.');
}
function resetMorphTargets() {
  morphControls.forEach(({targets,slider}) => {
    slider.value = '0';
    targets.forEach(({mesh,index}) => { mesh.morphTargetInfluences[index] = 0; });
    slider.dispatchEvent(new Event('input'));
  });
  toast('הבעות הפנים אופסו');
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
$('autoRigButton').addEventListener('click', autoRigModel);
$('resetMorphs').addEventListener('click', resetMorphTargets);
$('createFaceMorphs').addEventListener('click', createProceduralFaceMorphs);
['jointX','jointY','jointZ'].forEach(id => $(id).addEventListener('input', updateSelectedJoint));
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
  const rigView = button.dataset.panel === 'rigPanel';
  document.querySelector('.app-shell')?.classList.toggle('rig-view', rigView);
  $('gridToggle').hidden = rigView;
  $('axesToggle').hidden = rigView;
  $('viewportHint').hidden = rigView || !modelRoot;
  requestAnimationFrame(() => {
    resize();
    if (modelRoot) fitCamera(modelRoot);
    if (renderer) renderer.render(scene, camera);
  });
}));
document.querySelectorAll('.rig-subnav-item').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.rig-subnav-item').forEach(item => item.classList.toggle('active', item === button));
  document.querySelectorAll('.rig-subpage').forEach(page => page.classList.toggle('active', page.id === button.dataset.rigPage));
}));
$('analyzeButton').disabled = true;
$('autoRigButton').disabled = true;

initScene();
