// m.winter0.workers.dev — R2 기반 이미지 합성 (SVG 출력)
// ?t=worldmap
// ?t=meta       메타데이터 JSON 반환 (CORS 허용)
// ?t=prompt     바베챗용 프롬프트 텍스트 자동 생성 (WORLDS/PLACES 기반)
//
// 지원 파라미터 (worldmap):
//   &world=floor1          월드 키 (또는 한글 alias: '1층'). 생략 시 자동 추론
//   &at=장소명              내 위치 (PLACES 룩업, alias 지원, 또는 x300y500 형식)
//   &x=&y=                 POI 핀 (★ 심볼, 블루). 등록 안 된 위치 마킹용
//   &p=장소§이름§관계|...    다른 사람들 (멀티플레이어)
//                           관계: 아군(또는 비움) / 적 / 파티 / 중립
//                           장소 자리에 xNNNyNNN 박으면 직접 좌표
//   &path=A,B,C            이동 경로 (마지막이 목적지, 중간은 경유지)
//   &labels=on             해당 월드의 모든 PLACES 라벨 자동 표시
//   &grid=on               100px 격자 + 좌표 라벨 오버레이 (좌표 디버그용)
//
// 예시:
//   /?t=worldmap&world=1층&at=감시자의+탑
//   /?t=worldmap&world=1층&at=x600y400              (내 위치 직접 좌표)
//   /?t=worldmap&world=floor4&labels=on             (4층 모든 장소 라벨 표시)
//   /?t=worldmap&world=floor5&x=500&y=400           (POI 핀)
//   /?t=worldmap&world=1층&at=감시자의+탑&x=300&y=500 (내 위치 + POI 동시)
//   /?t=meta                                    (map.html이 fetch로 사용)

// ════════════════════════════════════════════
//  공용 헬퍼 (worker-st 컨벤션)
// ════════════════════════════════════════════

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeInt(v, fallback = 0, min = -10000, max = 10000) {
  const n = parseInt(v);
  if (isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// 이미지 크기 비례 스케일 — 고정 px에 곱해서 화면상 크기 일정 유지
// 기준 1024 (아인크라드). 1254 → ×1.225, 그보다 크면 더 키움
function sc(n, s) { return Math.round(n * s * 1000) / 1000; }

function mimeFromKey(key) {
  const k = key.toLowerCase();
  if (k.endsWith('.png'))  return 'image/png';
  if (k.endsWith('.jpg') || k.endsWith('.jpeg')) return 'image/jpeg';
  if (k.endsWith('.webp')) return 'image/webp';
  if (k.endsWith('.gif'))  return 'image/gif';
  return 'image/png';
}

async function r2ToDataURI(env, key) {
  const obj = await env.MAPS.get(key);
  if (!obj) return null;
  const buf = await obj.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return `data:${mimeFromKey(key)};base64,${btoa(binary)}`;
}

// ════════════════════════════════════════════
//  WORLDS / PLACES / GROUPS 매핑
// ════════════════════════════════════════════

const WORLDS = {
  // 검증용
  test:    { src: 'test-grid.png',  w: 1024, h: 1024, alias: [],      group: 'test' },

  // 아인크라드 10층
  floor1:  { src: 'world/f01.webp', w: 1024, h: 1024, alias: ['1층',  '여명의 평원'],                 group: 'aincrad' },
  floor2:  { src: 'world/f02.webp', w: 1024, h: 1024, alias: ['2층',  '푸른 안개의 호수'],            group: 'aincrad' },
  floor3:  { src: 'world/f03.webp', w: 1024, h: 1024, alias: ['3층',  '바닷바람 무역항'],             group: 'aincrad' },
  floor4:  { src: 'world/f04.webp', w: 1024, h: 1024, alias: ['4층',  '요정의 물거울 쉼터'],          group: 'aincrad' },
  floor5:  { src: 'world/f05.webp', w: 1024, h: 1024, alias: ['5층',  '백야의 왕도'],                 group: 'aincrad' },
  floor6:  { src: 'world/f06.webp', w: 1024, h: 1024, alias: ['6층',  '고목의 정령 숲'],              group: 'aincrad' },
  floor7:  { src: 'world/f07.webp', w: 1024, h: 1024, alias: ['7층',  '단풍과 온천의 산등성이'],      group: 'aincrad' },
  floor8:  { src: 'world/f08.webp', w: 1024, h: 1024, alias: ['8층',  '전운의 요새'],                 group: 'aincrad' },
  floor9:  { src: 'world/f09.webp', w: 1024, h: 1024, alias: ['9층',  '환상의 화원'],                 group: 'aincrad' },
  floor10: { src: 'world/f10.webp', w: 1024, h: 1024, alias: ['10층', '종언의 옥좌'],                 group: 'aincrad' },

  // 판타지 — 루시드 판타지아
  lucid:   { src: 'fantasy/lucidfantasia.png', w: 1254, h: 1254, alias: ['루시드비아', 'Lucidvia'],   group: 'fantasy' },
};

const PLACES = {
  // 검증용 (test 월드)
  'center':     { world: 'test', x: 512, y: 512, alias: ['중앙', 'middle'] },
  'upperleft':  { world: 'test', x: 100, y: 100, alias: ['좌상단'] },
  'lowerright': { world: 'test', x: 900, y: 900, alias: ['우하단'] },
  'topright':   { world: 'test', x: 900, y: 100, alias: ['우상단'] },
  'bottomleft': { world: 'test', x: 100, y: 900, alias: ['좌하단'] },

  // ─── 1층 : 여명의 평원 ───
  'f1_starter':         { world: 'floor1', x: 522, y: 450, alias: ['개척자의 원형 성채'] },
  'f1_silver_river':    { world: 'floor1', x: 410, y: 530, alias: ['은빛물결 강'] },
  'f1_wheat_village':   { world: 'floor1', x: 220, y: 680, alias: ['풍요의 밀밭 촌락'] },
  'f1_spring_village':  { world: 'floor1', x: 750, y: 660, alias: ['평온의 샘터 마을'] },
  'f1_watcher_tower':   { world: 'floor1', x: 540, y: 100, alias: ['감시자의 탑'] },
  'f1_shade_forest':    { world: 'floor1', x: 150, y: 350, alias: ['서쪽 짙은 그늘 숲'] },
  'f1_rocky_mountain':  { world: 'floor1', x: 850, y: 300, alias: ['동쪽 깎아지른 바위산'] },

  // ─── 2층 : 푸른 안개의 호수 ───
  'f2_stilt_village':   { world: 'floor2', x: 512, y: 500, alias: ['물안개 수상 마을'] },
  'f2_scale_lake':      { world: 'floor2', x: 795, y: 622, alias: ['고요한 비늘 호수'] },
  'f2_ferry_cabin':     { world: 'floor2', x: 730, y: 260, alias: ['외딴 나루터 오두막'] },
  'f2_guardian_tower':  { world: 'floor2', x: 490, y:  80, alias: ['이끼 낀 수호탑'] },
  'f2_forest_rapids':   { world: 'floor2', x: 250, y: 200, alias: ['북서쪽 얕은 숲 여울'] },

  // ─── 3층 : 바닷바람 무역항 ───
  'f3_port_city':       { world: 'floor3', x: 780, y: 580, alias: ['붉은 지붕의 항구도시'] },
  'f3_ashen_bay':       { world: 'floor3', x: 450, y: 700, alias: ['잿빛 모래 만'] },
  'f3_hilltop':         { world: 'floor3', x: 220, y: 480, alias: ['언덕 위 촌락'] },
  'f3_windmill_farm':   { world: 'floor3', x: 180, y: 260, alias: ['풍차 언덕 농장'] },
  'f3_lighthouse':      { world: 'floor3', x: 180, y: 700, alias: ['길잡이 등대'] },
  'f3_outer_wall':      { world: 'floor3', x: 800, y: 200, alias: ['북동쪽 외곽 성벽 길'] },
  'f3_observatory':     { world: 'floor3', x: 509, y:  97, alias: ['별바라기 전망대'] },

  // ─── 4층 : 요정의 물거울 쉼터 ───
  'f4_guesthouse':      { world: 'floor4', x: 500, y: 130, alias: ['호숫가 영빈관'] },
  'f4_mirror_lake':     { world: 'floor4', x: 512, y: 500, alias: ['요정의 거울 호수'] },
  'f4_floating_stone':  { world: 'floor4', x: 420, y: 590, alias: ['중앙 부유석'] },
  'f4_jade_mansion':    { world: 'floor4', x: 840, y: 440, alias: ['비취색 저택'] },
  'f4_mossy_cliff':     { world: 'floor4', x: 200, y: 800, alias: ['남서쪽 이끼 낀 벼랑'] },

  // ─── 5층 : 백야의 왕도 ───
  'f5_palace':          { world: 'floor5', x: 512, y: 450, alias: ['태양왕의 대궁전'] },
  'f5_waterway':        { world: 'floor5', x: 512, y: 530, alias: ['십자 수로'] },
  'f5_garden':          { world: 'floor5', x: 260, y: 170, alias: ['귀족들의 정원'] },
  'f5_training':        { world: 'floor5', x: 800, y: 750, alias: ['기사단 훈련소'] },
  'f5_cathedral':       { world: 'floor5', x: 790, y: 190, alias: ['별빛 대성당'] },
  'f5_old_town':        { world: 'floor5', x: 200, y: 800, alias: ['남서쪽 잊힌 구시가지'] },

  // ─── 6층 : 고목의 정령 숲 ───
  'f6_stone_plaza':     { world: 'floor6', x: 512, y: 450, alias: ['고대석 판석 광장'] },
  'f6_root_village':    { world: 'floor6', x: 218, y: 556, alias: ['세계수의 뿌리 마을'] },
  'f6_herbalist':       { world: 'floor6', x: 500, y: 800, alias: ['약초꾼의 계단밭'] },
  'f6_altar':           { world: 'floor6', x: 740, y: 250, alias: ['이름 잊힌 자의 제단'] },
  'f6_vine_maze':       { world: 'floor6', x: 250, y: 200, alias: ['북서쪽 덩굴나무 미로'] },
  'f6_secret_workshop': { world: 'floor6', x: 745, y: 630, alias: ['초록이슬 비밀 공방'] },

  // ─── 7층 : 단풍과 온천의 산등성이 ───
  'f7_market':          { world: 'floor7', x: 450, y: 750, alias: ['홍련의 저잣거리'] },
  'f7_dragon_bath':     { world: 'floor7', x: 760, y: 300, alias: ['솟아오르는 용의 탕'] },
  'f7_paddies':         { world: 'floor7', x: 230, y: 250, alias: ['황금빛 다랑논'] },
  'f7_maple_valley':    { world: 'floor7', x: 450, y: 450, alias: ['단풍잎 계곡'] },
  'f7_fox_hideout':     { world: 'floor7', x: 520, y: 100, alias: ['구미호의 은신처'] },
  'f7_maple_grove':     { world: 'floor7', x: 881, y: 708, alias: ['남동쪽 단풍나무 군락지'] },

  // ─── 8층 : 전운의 요새 ───
  'f8_fortress':        { world: 'floor8', x: 512, y: 650, alias: ['강철 맹세의 요새'] },
  'f8_trench':          { world: 'floor8', x: 512, y: 430, alias: ['마르지 않는 참호'] },
  'f8_outpost':         { world: 'floor8', x: 220, y: 340, alias: ['전초기지 야영지'] },
  'f8_siege':           { world: 'floor8', x: 750, y: 340, alias: ['공성 병기 정비소'] },
  'f8_demon_castle':    { world: 'floor8', x: 500, y: 180, alias: ['검은 뿔의 마성'] },
  'f8_barricade':       { world: 'floor8', x: 200, y: 800, alias: ['남서쪽 무너진 방책'] },

  // ─── 9층 : 환상의 화원 ───
  'f9_greenhouse':      { world: 'floor9', x: 630, y: 460, alias: ['수정 온실 정원'] },
  'f9_eternal_spring':  { world: 'floor9', x: 225, y: 709, alias: ['영원한 봄의 군락'] },
  'f9_petal_manors':    { world: 'floor9', x: 780, y: 730, alias: ['꽃잎 지붕 장원들'] },
  'f9_briar':           { world: 'floor9', x: 512, y: 460, alias: ['가시덤불 미궁'] },
  'f9_rose_fence':      { world: 'floor9', x: 850, y: 200, alias: ['북동쪽 장미 덩굴 울타리'] },
  'f9_fountain_plaza':  { world: 'floor9', x: 201, y: 248, alias: ['꽃비 내리는 분수 광장'] },

  // ─── 10층 : 종언의 옥좌 ───
  'f10_blood_path':     { world: 'floor10', x: 500, y: 850, alias: ['피의 진입로'] },
  'f10_mana_tower':     { world: 'floor10', x: 180, y: 250, alias: ['부서진 마력탑'] },
  'f10_execution':      { world: 'floor10', x: 800, y: 350, alias: ['버려진 처형장'] },
  'f10_demon_castle':   { world: 'floor10', x: 512, y: 350, alias: ['검붉은 심연의 마왕성'] },
  'f10_cemetery':       { world: 'floor10', x: 333, y: 156, alias: ['북서쪽 잿빛 묘지'] },
  'f10_blood_altar':    { world: 'floor10', x: 781, y: 615, alias: ['남동쪽 피 묻은 제단'] },

  // ─── 루시드비아 : 루시드 판타지아 (6구역 × 거점+지역) ───
  'lf_sea_palace':      { world: 'lucid', x: 627,  y: 627,  alias: ['중앙 해상궁전'] },
  'lf_central_lake':    { world: 'lucid', x: 627,  y: 500,  alias: ['중앙 대호수'] },
  'lf_garden_palace':   { world: 'lucid', x: 326,  y: 200,  alias: ['녹색 장미의 정원궁'] },
  'lf_great_forest':    { world: 'lucid', x: 240,  y: 300,  alias: ['녹음의 대삼림'] },
  'lf_rose_city':       { world: 'lucid', x: 204,  y: 822,  alias: ['초원의 장미도시'] },
  'lf_west_plain':      { world: 'lucid', x: 216,  y: 592,  alias: ['서쪽 초원'] },
  'lf_ice_citadel':     { world: 'lucid', x: 791,  y: 118,  alias: ['얼음 꽃의 성채'] },
  'lf_frostland':       { world: 'lucid', x: 961,  y: 240,  alias: ['영원한 빙설지대'] },
  'lf_magma_fortress':  { world: 'lucid', x: 1100, y: 600,  alias: ['마그마의 요새'] },
  'lf_volcano':         { world: 'lucid', x: 946,  y: 705,  alias: ['불타는 화산지대'] },
  'lf_isle_palace':     { world: 'lucid', x: 784,  y: 996,  alias: ['섬들의 장미 궁전'] },
  'lf_south_isles':     { world: 'lucid', x: 507,  y: 1066, alias: ['남쪽 군도'] },
};

// 그룹 메타 — map.html이 카테고리 자동 생성용으로 사용
// 새 세계관 추가 시 여기에 한 줄, WORLDS에 group 필드만 박으면 끝
const GROUPS = {
  test:    { label: '검증용',     icon: '🧪', order: 99 },
  aincrad: { label: '아인크라드', icon: '🗡️', order: 1 },
  fantasy: { label: '판타지',     icon: '🔮', order: 2 },
};

function findWorld(name) {
  if (!name) return null;
  if (WORLDS[name]) return { ...WORLDS[name], key: name };
  for (const [key, w] of Object.entries(WORLDS)) {
    if (w.alias && w.alias.includes(name)) {
      return { ...w, key };
    }
  }
  return null;
}

function findPlace(name, worldContext) {
  if (!name) return null;

  // 1) 정식 키 매칭 — world 컨텍스트 있으면 매칭되는 경우만 채택
  if (PLACES[name]) {
    const p = PLACES[name];
    if (!worldContext || p.world === worldContext) {
      return { ...p, key: name };
    }
  }

  // 2) world 컨텍스트가 있으면 같은 world 내에서만 alias 매칭 (타 월드 좌표 혼입 방지)
  if (worldContext) {
    for (const [key, p] of Object.entries(PLACES)) {
      if (p.world === worldContext && p.alias && p.alias.includes(name)) {
        return { ...p, key };
      }
    }
    return null;
  }

  // 3) world 컨텍스트가 없을 때만 전체 alias 매칭 (첫 매칭)
  for (const [key, p] of Object.entries(PLACES)) {
    if (p.alias && p.alias.includes(name)) {
      return { ...p, key };
    }
  }

  return null;
}

// PLACE 표시명 — 한글 alias 우선, 없으면 정식 키
function getPlaceDisplayName(key, place) {
  if (place.alias && place.alias.length > 0) {
    const ko = place.alias.find(a => /[\u3131-\uD79D\uAC00-\uD7A3]/.test(a));
    if (ko) return ko;
    return place.alias[0];
  }
  return key;
}

// ════════════════════════════════════════════
//  관계별 색상 매핑 (멀티플레이어)
// ════════════════════════════════════════════

const REL_COLOR = {
  '아군':   '#8888CC',
  '적':     '#EE1166',
  '파티':   '#00BBDD',
  '중립':   '#CCAA88',
};
const ME_RING    = '#BB6688';
const ME_DOT     = '#DDAACC';
const STROKE     = '#0d0f1f';
const PATH_COLOR = '#FF7722';   // 점선/경유지/목적지 통일 (오렌지)
const PLACE_LBL  = '#FFFFFF';   // labels=on 배경 라벨 (흰색 + 두꺼운 외곽선)
const POI_COLOR  = '#0077DD';   // &x=&y= POI 핀 (블루)

function relColor(rel) {
  return REL_COLOR[rel] || REL_COLOR['아군'];
}

// 참조(장소명 또는 xNNNyNNN) → 좌표
function resolveRef(ref, worldContext) {
  const m = ref.match(/^x(\d+)y(\d+)$/);
  if (m) return { x: parseInt(m[1]), y: parseInt(m[2]), refWorld: null };
  const place = findPlace(ref, worldContext);
  if (place) return { x: place.x, y: place.y, refWorld: place.world };
  return null;
}

// ════════════════════════════════════════════
//  META — map.html이 fetch로 가져갈 JSON
// ════════════════════════════════════════════

function renderMeta() {
  return JSON.stringify({
    worlds: WORLDS,
    places: PLACES,
    groups: GROUPS,
    colors: {
      rel: REL_COLOR,
      me_ring: ME_RING,
      me_dot: ME_DOT,
      stroke: STROKE,
      path: PATH_COLOR,
      place_label: PLACE_LBL,
      poi: POI_COLOR,
    },
  });
}

// ════════════════════════════════════════════
//  PROMPT — 바베챗용 프롬프트 자동 생성
//  WORLDS/PLACES 변경 시 자동 반영됨
//  사용: GET /?t=prompt → text/plain 반환
// ════════════════════════════════════════════

// 짧은 alias (예: '1층')
function worldShortAlias(world, fallbackKey) {
  if (world.alias && world.alias.length > 0) {
    const short = world.alias.find(a => /^\d+층$/.test(a));
    if (short) return short;
    return world.alias[0];
  }
  return fallbackKey;
}

// 긴 부제 (예: '여명의 평원')
function worldLongAlias(world) {
  if (!world.alias) return null;
  const long = world.alias.find(a => !/^\d+층$/.test(a) && /[\u3131-\uD79D\uAC00-\uD7A3]/.test(a));
  return long || null;
}

function renderPrompt() {
  // 1) PLACES를 world별로 그룹화
  const placesByWorld = {};
  for (const [key, p] of Object.entries(PLACES)) {
    if (!placesByWorld[p.world]) placesByWorld[p.world] = [];
    placesByWorld[p.world].push({ key, ...p });
  }

  // 2) WORLDS를 group별로 그룹화
  const worldsByGroup = {};
  for (const [key, w] of Object.entries(WORLDS)) {
    const g = w.group || 'misc';
    if (!worldsByGroup[g]) worldsByGroup[g] = [];
    worldsByGroup[g].push({ key, ...w });
  }

  // 3) group을 order 순서대로 (test 제외)
  const sortedGroups = Object.entries(GROUPS)
    .filter(([g]) => g !== 'test')
    .sort((a, b) => (a[1].order || 99) - (b[1].order || 99));

  let out = '';
  out += '## 월드맵 이미지 출력 규칙\n\n';
  out += '아래 URL 형식으로 월드맵 이미지를 출력한다.\n';
  out += '도메인: https://m.winter0.workers.dev\n';
  out += '기본형식: ![](https://m.winter0.workers.dev/?t=worldmap&...)\n';
  out += '※ URL 뒤에 --- 붙이면 렌더링 안정성 ↑\n\n';

  out += '### 좌표계\n';
  out += '원점(0,0)은 지도의 좌상단.\n';
  out += 'x는 오른쪽으로 증가, y는 아래로 증가.\n';
  out += '각 월드의 좌표 범위는 아래 월드별 크기(가로×세로) 참조.\n\n';

  out += '### 파라미터 (모두 선택, 자유 조합)\n';
  out += '&world=    월드 지정. 생략 시 at에서 자동 추론\n';
  out += '&at=       내 위치 (등록 장소명/alias, 또는 x300y500 식 직접 좌표).\n';
  out += '            라벨은 항상 "내 위치" 로 표시됨\n';
  out += '&x= &y=    POI 핀 (★ 심볼, 블루). 등록 안 된 위치 마킹용.\n';
  out += '            내 위치(&at)와 동시 사용 가능\n';
  out += '&p=        다른 사람 (장소§이름§관계, |로 다인 구분)\n';
  out += '            관계: 아군(기본)/적/파티/중립\n';
  out += '            장소 자리에 x500y400 식 좌표 가능\n';
  out += '&path=     이동 경로. 콤마 구분, 마지막=목적지, 중간=경유지\n';
  out += '&labels=on 현재 월드의 모든 등록 장소 라벨 표시\n';
  out += '&grid=on   100px 격자 + 좌표 라벨 (디버그용)\n\n';

  // 4) 그룹별 월드 + 층별 등록 장소
  for (const [groupKey, groupMeta] of sortedGroups) {
    const worldsInGroup = worldsByGroup[groupKey];
    if (!worldsInGroup || worldsInGroup.length === 0) continue;

    const groupTitle = `${groupMeta.icon ? groupMeta.icon + ' ' : ''}${groupMeta.label}`;
    out += `### ${groupTitle} — 월드 & 등록 장소\n\n`;

    for (const w of worldsInGroup) {
      const short = worldShortAlias(w, w.key);
      const long = worldLongAlias(w);
      out += `▸ ${short}`;
      if (long) out += ` 「${long}」`;
      out += ` (${w.w}×${w.h})\n`;

      const places = placesByWorld[w.key] || [];
      if (places.length === 0) {
        out += '   (등록 장소 없음)\n';
      } else {
        for (const p of places) {
          out += `   - ${getPlaceDisplayName(p.key, p)} (${p.x},${p.y})\n`;
        }
      }
      out += '\n';
    }
  }

  // 5) 사용 예시 — 핵심만
  out += '### 사용 예시\n\n';
  out += '▸ 맵만 표시:\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층)\n\n';
  out += '▸ 내 위치 (등록 장소명):\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&at=감시자의+탑)\n\n';
  out += '▸ 내 위치 (직접 좌표 — 등록 안 된 곳에 내가 있을 때):\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&at=x600y400)\n\n';
  out += '▸ POI 핀 (★ 심볼로 좌표 표시):\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&x=300&y=500)\n\n';
  out += '▸ 내 위치 + POI 동시:\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&at=감시자의+탑&x=300&y=500)\n\n';
  out += '▸ 파티/적 동시 표시:\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&at=감시자의+탑&p=은빛물결+강§아스나§파티|서쪽+짙은+그늘+숲§오크§적)\n\n';
  out += '▸ 이동 경로 (시작점=at, 중간=경유지, 마지막=목적지):\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&at=감시자의+탑&path=은빛물결+강,풍요의+밀밭+촌락)\n\n';
  out += '▸ 좌표에 사람 직접 박기 (등록 안 된 위치):\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&at=감시자의+탑&p=x300y500§정체불명§적)\n\n';
  out += '▸ 전체 조망 (모든 장소 라벨):\n';
  out += '  ![](https://m.winter0.workers.dev/?t=worldmap&world=1층&labels=on)\n\n';

  // 6) 인코딩
  out += '### 인코딩 규칙 (필수)\n';
  out += '공백 → +    (예: 여명의 평원 → 여명의+평원)\n';
  out += '#    → %23  (fragment 인식 방지)\n';
  out += '(    → %28\n';
  out += ')    → %29  (마크다운 괄호 매칭 방지)\n';
  out += '한글·§·|·, 는 그대로 사용 가능\n';
  out += 'URL은 절대 줄바꿈하지 않는다 (한 줄로)\n';

  return out;
}

// ════════════════════════════════════════════
//  멀티플레이어 파싱 (p=...)
// ════════════════════════════════════════════

function parsePartners(pParam) {
  if (!pParam) return [];
  return pParam.split('|').map(rec => {
    const f = rec.split('§');
    return {
      ref:      (f[0] || '').trim(),
      name:     (f[1] || '').trim(),
      relation: (f[2] || '').trim() || '아군',
    };
  }).filter(r => r.ref);
}

// ════════════════════════════════════════════
//  경로 파싱 (path=A,B,C)
// ════════════════════════════════════════════

function parsePath(pathParam) {
  if (!pathParam) return [];
  return pathParam.split(',').map(s => s.trim()).filter(s => s);
}

// ════════════════════════════════════════════
//  겹침 분산 (시계 12시부터 부채꼴) — 사람 마커만
// ════════════════════════════════════════════

function distributeMarkers(markers) {
  const R = 25;
  const groups = new Map();
  markers.forEach(m => {
    const key = `${m.origX},${m.origY}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  });

  groups.forEach(group => {
    if (group.length === 1) {
      group[0].x = group[0].origX;
      group[0].y = group[0].origY;
      return;
    }
    const me = group.find(m => m.isMe);
    const others = group.filter(m => !m.isMe);
    const ordered = me ? [me, ...others] : others;

    const step = (2 * Math.PI) / ordered.length;
    ordered.forEach((m, i) => {
      const angle = i * step - Math.PI / 2;
      m.x = m.origX + R * Math.cos(angle);
      m.y = m.origY + R * Math.sin(angle);
    });
  });
}

// ════════════════════════════════════════════
//  렌더링 — 마커
// ════════════════════════════════════════════

function renderMyMarker(x, y, label, s) {
  const r1 = sc(21, s), r2 = sc(40, s), rIn = sc(11, s), rDot = sc(4, s);
  return `
<circle cx="${x}" cy="${y}" r="${r1}" fill="none" stroke="${STROKE}" stroke-width="${sc(6,s)}" opacity="0.45">
  <animate attributeName="r" values="${r1};${r2};${r1}" dur="1.8s" repeatCount="indefinite"/>
  <animate attributeName="opacity" values="0.45;0;0.45" dur="1.8s" repeatCount="indefinite"/>
</circle>
<circle cx="${x}" cy="${y}" r="${r1}" fill="none" stroke="${ME_RING}" stroke-width="${sc(3,s)}" opacity="0.85">
  <animate attributeName="r" values="${r1};${r2};${r1}" dur="1.8s" repeatCount="indefinite"/>
  <animate attributeName="opacity" values="0.85;0;0.85" dur="1.8s" repeatCount="indefinite"/>
</circle>
<circle cx="${x}" cy="${y}" r="${rIn}" fill="${ME_RING}" stroke="${STROKE}" stroke-width="${sc(2.5,s)}"/>
<circle cx="${x}" cy="${y}" r="${rDot}"  fill="${ME_DOT}"/>
<text x="${x + sc(22,s)}" y="${y + sc(8,s)}"
      font-family="'Courier New',monospace" font-size="${sc(22,s)}" font-weight="900"
      fill="${ME_DOT}" stroke="${STROKE}" stroke-width="${sc(5,s)}" paint-order="stroke">${esc(label)}</text>`;
}

function renderOtherMarker(m, s) {
  const color = relColor(m.relation);
  return `
<circle cx="${m.x}" cy="${m.y}" r="${sc(8,s)}" fill="${color}" stroke="${STROKE}" stroke-width="${sc(2,s)}"/>
<text x="${m.x + sc(14,s)}" y="${m.y + sc(6,s)}"
      font-family="'Courier New',monospace" font-size="${sc(16,s)}" font-weight="900"
      fill="${color}" stroke="${STROKE}" stroke-width="${sc(4,s)}" paint-order="stroke">${esc(m.name)}</text>`;
}

// POI 핀 (★ 심볼, 천천히 자체 회전). x=&y= 로 좌표 직접 박은 경우.
function renderPoiMarker(x, y, s) {
  return `
<g transform="translate(${x},${y})">
  <g>
    <text x="0" y="0"
          font-family="'Courier New',monospace" font-size="${sc(36,s)}" font-weight="900"
          fill="${POI_COLOR}" stroke="${STROKE}" stroke-width="${sc(4,s)}" paint-order="stroke"
          text-anchor="middle" dominant-baseline="central">★</text>
    <animateTransform attributeName="transform" type="rotate"
                      from="0" to="360" dur="6s" repeatCount="indefinite"/>
  </g>
</g>`;
}

// labels=on: 배경 PLACE 라벨 (흰색 + 두꺼운 외곽선, 마커 아래)
function renderPlaceLabel(x, y, name, s) {
  return `
<text x="${x}" y="${y + sc(24,s)}"
      font-family="'Courier New',monospace" font-size="${sc(15,s)}" font-weight="700"
      fill="${PLACE_LBL}" stroke="${STROKE}" stroke-width="${sc(5,s)}" paint-order="stroke"
      text-anchor="middle">${esc(name)}</text>`;
}

// 월드 타이틀 (좌측 상단, 항상 표시, 흰색 + 두꺼운 외곽선)
// alias가 있으면 ' · ' 로 연결 (예: "1층 · 여명의 평원"), 없으면 정식 키
function renderWorldTitle(world, key, s) {
  const aliases = (world.alias || []).filter(a => a);
  const title = aliases.length > 0 ? aliases.join(' · ') : key;
  return `
<text x="${sc(24,s)}" y="${sc(44,s)}"
      font-family="'Courier New',monospace" font-size="${sc(22,s)}" font-weight="700"
      fill="#FFFFFF" stroke="${STROKE}" stroke-width="${sc(6,s)}" paint-order="stroke">${esc(title)}</text>`;
}

// 격자 오버레이 (grid=on 일 때만)
// step 간격으로 격자선 + 좌표 라벨. W, H에 자동 적응 (1024 아니어도 OK)
function renderGrid(W, H, step = 100, s = 1) {
  const lineColor = '#DDAACC';
  const lineOpacity = 0.3;
  const fs = sc(13, s), sw = sc(3, s), lw = sc(1.5, s), off = sc(4, s);
  let svg = '';

  // 세로선
  for (let x = 0; x <= W; x += step) {
    svg += `<line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="${lineColor}" stroke-width="${lw}" opacity="${lineOpacity}"/>`;
  }
  // 가로선
  for (let y = 0; y <= H; y += step) {
    svg += `<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${lineColor}" stroke-width="${lw}" opacity="${lineOpacity}"/>`;
  }
  // x축 좌표 라벨 (상단)
  for (let x = 0; x <= W; x += step) {
    svg += `<text x="${x + off}" y="${sc(16,s)}"
            font-family="'Courier New',monospace" font-size="${fs}" font-weight="700"
            fill="#FFFFFF" stroke="${STROKE}" stroke-width="${sw}" paint-order="stroke">${x}</text>`;
  }
  // y축 좌표 라벨 (좌측)
  for (let y = step; y <= H; y += step) {
    svg += `<text x="${off}" y="${y - off}"
            font-family="'Courier New',monospace" font-size="${fs}" font-weight="700"
            fill="#FFFFFF" stroke="${STROKE}" stroke-width="${sw}" paint-order="stroke">${y}</text>`;
  }
  return svg;
}

// ════════════════════════════════════════════
//  렌더링 — 경로 (점선) / 경유지(다이아몬드) / 목적지(깃발)
// ════════════════════════════════════════════

function renderPathLine(points, s) {
  if (points.length < 2) return '';
  const d = 'M' + points.map(p => `${p.x},${p.y}`).join(' L');
  return `
<path d="${d}" stroke="${PATH_COLOR}" stroke-width="${sc(3,s)}" stroke-dasharray="${sc(10,s)} ${sc(6,s)}" fill="none" stroke-linecap="round">
  <animate attributeName="stroke-dashoffset" from="0" to="${sc(-16,s)}" dur="0.8s" repeatCount="indefinite"/>
</path>`;
}

function renderWaypoint(x, y, s) {
  const S  = sc(11, s);
  const sm = sc(4, s);
  return `
<polygon points="${x},${y - S} ${x + S},${y} ${x},${y + S} ${x - S},${y}"
         fill="${STROKE}" stroke="${PATH_COLOR}" stroke-width="${sc(2.5,s)}"/>
<polygon points="${x},${y - sm} ${x + sm},${y} ${x},${y + sm} ${x - sm},${y}"
         fill="${PATH_COLOR}"/>`;
}

function renderDestination(x, y, s) {
  const POLE_H = sc(36, s);
  const FLAG_W = sc(30, s);
  const top    = y - POLE_H;
  return `
<line x1="${x}" y1="${y}" x2="${x}" y2="${top}" stroke="${PATH_COLOR}" stroke-width="${sc(2.5,s)}"/>
<polygon points="${x},${top} ${x + FLAG_W},${top + sc(6,s)} ${x},${top + sc(18,s)}"
         fill="${PATH_COLOR}" stroke="${STROKE}" stroke-width="${sc(1.5,s)}"/>
<circle cx="${x}" cy="${y}" r="${sc(4,s)}" fill="${PATH_COLOR}"/>`;
}

// ════════════════════════════════════════════
//  WORLDMAP
// ════════════════════════════════════════════

async function renderWorldmap(params, env) {
  const atRaw     = params.get('at') || '';
  const xParam    = params.get('x');
  const yParam    = params.get('y');
  const pParam    = params.get('p') || '';
  const pathRaw   = params.get('path') || '';
  const labelsOn  = params.get('labels') === 'on';
  const gridOn    = params.get('grid') === 'on';
  let   worldRaw  = params.get('world') || '';

  // 사용자가 명시한 world 컨텍스트 (PLACES 룩업 시 우선 매칭용)
  // 입력값(예: '1층') → 정식 키('floor1')로 변환해서 사용
  let worldCtx = null;
  if (worldRaw) {
    const w = findWorld(worldRaw);
    if (w) worldCtx = w.key;
  }

  const markers = [];

  // 1) 내 위치 (&at — 등록 장소명/alias 또는 x300y500 형식)
  if (atRaw) {
    const ref = resolveRef(atRaw, worldCtx);
    if (ref) {
      markers.push({ origX: ref.x, origY: ref.y, x: ref.x, y: ref.y, isMe: true, label: '내 위치' });
      if (!worldRaw && ref.refWorld) { worldRaw = ref.refWorld; worldCtx = ref.refWorld; }
    }
  }

  // 1-b) POI 핀 (&x=&y= — 등록 안 된 위치 마킹용. &at과 동시 사용 가능)
  if (xParam !== null && yParam !== null) {
    const ix = safeInt(xParam, 0, 0, 10000);
    const iy = safeInt(yParam, 0, 0, 10000);
    markers.push({ origX: ix, origY: iy, x: ix, y: iy, isPoi: true });
  }

  // 2) 다른 사람들
  const partners = parsePartners(pParam);
  for (const p of partners) {
    const pos = resolveRef(p.ref, worldCtx);
    if (pos) {
      markers.push({
        origX: pos.x, origY: pos.y,
        x: pos.x, y: pos.y,
        isMe: false,
        name: p.name,
        relation: p.relation,
      });
      if (!worldRaw && pos.refWorld) { worldRaw = pos.refWorld; worldCtx = pos.refWorld; }
    }
  }

  // 3) 경로 (경유지 + 목적지)
  const pathRefs = parsePath(pathRaw);
  const waypoints = [];
  for (const ref of pathRefs) {
    const pos = resolveRef(ref, worldCtx);
    if (pos) {
      waypoints.push({ x: pos.x, y: pos.y });
      if (!worldRaw && pos.refWorld) { worldRaw = pos.refWorld; worldCtx = pos.refWorld; }
    }
  }

  // 4) 월드 확정 (findWorld 사용 — alias 지원)
  if (!worldRaw) worldRaw = 'test';
  const world = findWorld(worldRaw);
  if (!world) return null;
  const worldKey = world.key;

  // 5) 사람 마커 겹침 분산 (POI 제외 — 명시 좌표 그대로 유지)
  const distributable = markers.filter(m => !m.isPoi);
  distributeMarkers(distributable);
  markers.filter(m => m.isPoi).forEach(m => { m.x = m.origX; m.y = m.origY; });

  // 6) 점선 좌표
  const meMarker = markers.find(m => m.isMe);
  const linePoints = [];
  if (meMarker && waypoints.length > 0) {
    linePoints.push({ x: meMarker.origX, y: meMarker.origY });
  }
  linePoints.push(...waypoints);

  // 7) R2 이미지
  const dataURI = await r2ToDataURI(env, world.src);
  if (!dataURI) return null;

  // 8) labels=on: 현재 월드에 속한 모든 PLACES 라벨 수집
  const placeLabels = [];
  if (labelsOn) {
    for (const [pk, p] of Object.entries(PLACES)) {
      // world 매칭: 정식 키 또는 alias 어느 쪽으로든
      const matchKey = p.world === worldKey;
      const matchAlias = world.alias && world.alias.includes(p.world);
      if (matchKey || matchAlias) {
        placeLabels.push({
          x: p.x, y: p.y,
          name: getPlaceDisplayName(pk, p),
        });
      }
    }
  }

  // 9) SVG 조립
  //    Z-order: 배경 → PLACE 라벨(배경 텍스트) → 점선 → 경유지 → 목적지 → 다른 사람들 → 나
  const W = world.w, H = world.h;
  const DISP = 750;
  const SCALE = ((W + H) / 2) / 1024;   // 1024 기준 글씨/마커 비례 스케일

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${DISP}" height="${DISP}" viewBox="0 0 ${W} ${H}">
<image href="${dataURI}" x="0" y="0" width="${W}" height="${H}"/>`;

  // 격자 오버레이 (grid=on 일 때만, 배경 직후)
  if (gridOn) {
    svg += renderGrid(W, H, 100, SCALE);
  }

  // 월드 타이틀 (좌상단, 배경 직후)
  svg += renderWorldTitle(world, worldKey, SCALE);

  // PLACE 배경 라벨
  for (const pl of placeLabels) {
    svg += renderPlaceLabel(pl.x, pl.y, pl.name, SCALE);
  }

  // 점선
  if (linePoints.length >= 2) {
    svg += renderPathLine(linePoints, SCALE);
  }

  // 경유지 다이아몬드
  for (let i = 0; i < waypoints.length - 1; i++) {
    svg += renderWaypoint(waypoints[i].x, waypoints[i].y, SCALE);
  }

  // 목적지 깃발
  if (waypoints.length > 0) {
    const dest = waypoints[waypoints.length - 1];
    svg += renderDestination(dest.x, dest.y, SCALE);
  }

  // 다른 사람들
  for (const m of markers) {
    if (!m.isMe && !m.isPoi) svg += renderOtherMarker(m, SCALE);
  }

  // POI 핀
  for (const m of markers) {
    if (m.isPoi) svg += renderPoiMarker(m.x, m.y, SCALE);
  }

  // 나
  for (const m of markers) {
    if (m.isMe) svg += renderMyMarker(m.x, m.y, m.label, SCALE);
  }

  svg += `</svg>`;
  return svg;
}

// ════════════════════════════════════════════
//  FETCH
// ════════════════════════════════════════════

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const params = url.searchParams;
    const t = params.get('t') || '';

    // ── 메타 엔드포인트 (JSON + CORS) ──
    if (t === 'meta') {
      return new Response(renderMeta(), {
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'access-control-allow-origin': '*',
          'cache-control': 'no-cache',
        },
      });
    }

    // ── 프롬프트 엔드포인트 (바베챗용 자동 생성 텍스트) ──
    if (t === 'prompt') {
      return new Response(renderPrompt(), {
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'access-control-allow-origin': '*',
          'cache-control': 'no-cache',
        },
      });
    }

    let svg;
    if (t === 'worldmap') {
      svg = await renderWorldmap(params, env);
      if (!svg) {
        return new Response(
          'worldmap: 잘못된 파라미터 또는 R2 fetch 실패\n\n' +
          '사용법:\n' +
          '  ?t=worldmap&world=1층\n' +
          '  ?t=worldmap&world=floor4&at=center                  (내 위치)\n' +
          '  ?t=worldmap&world=1층&at=x600y400                   (내 위치 직접 좌표)\n' +
          '  ?t=worldmap&world=4층&labels=on                     (모든 장소 라벨 표시)\n' +
          '  ?t=worldmap&world=floor5&x=500&y=400                (POI 핀)\n' +
          '  ?t=worldmap&at=중앙&p=upperleft§지나|topright§오크§적\n' +
          '  ?t=worldmap&at=center&path=upperleft,topright,lowerright\n\n' +
          '내 위치(&at): 등록 장소명/alias, 또는 x300y500 형식. 라벨은 "내 위치"\n' +
          'POI(&x=&y=): ★ 심볼(블루). 내 위치와 동시 사용 가능\n' +
          '관계 종류: 아군(생략 가능) / 적 / 파티 / 중립\n' +
          '경로 path: 콤마 구분, 마지막이 목적지(깃발), 중간은 경유지(다이아몬드)\n\n' +
          '등록된 월드: test / floor1~floor10 (한글 alias: 1층~10층)\n' +
          '등록된 장소 (test): center / upperleft / lowerright / topright / bottomleft\n' +
          '※ floor1~floor10의 PLACES는 좌표 찍어가며 점진적 추가 예정',
          { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
        );
      }
    } else {
      return new Response('사용 가능: ?t=worldmap | ?t=meta | ?t=prompt', {
        status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }

    return new Response(svg, {
      headers: { 'content-type': 'image/svg+xml', 'cache-control': 'no-cache' }
    });
  }
};
