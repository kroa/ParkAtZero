/**
 * 시·군·구별 정적 랜딩 페이지를 만든다.
 *
 * 이 앱은 페이지가 하나뿐인 SPA 라 크롤러가 보는 본문이 61자("JavaScript 가 필요합니다")밖에
 * 없었다. 색인될 내용도, "종로구 무료주차장" 같은 검색어에 걸릴 표면도 없다는 뜻이다.
 * 데이터 19,975곳이 이미 정적 JSON 이니 재료는 다 있다 — 빌드 때 진짜 목록이 담긴
 * HTML 을 만들어 둔다.
 *
 * 얇은 유입용 페이지를 뿌리려는 게 아니다. 각 페이지에는 그 지역에서 실제로 요금을 받지
 * 않는 주차장의 이름·주소·무료 조건·운영시간이 들어간다. 사람이 읽어서 쓸모가 있어야
 * 검색엔진에도 값이 있다.
 *
 * vite build 가 dist 를 비우므로 반드시 그 뒤에 돌린다.
 * 사용: npx tsx scripts/build-region-pages.ts [dist경로]
 */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { normalizeParking } from '@/lib/normalize'
import { extractFreeRules } from '@/lib/timeRules'
import { evaluate } from '@/lib/freeCalc'
import type { Parking } from '@/types/parking'
import { parseRegion, regionPath } from './lib/region.mjs'

const SITE = process.env.SITE_ORIGIN ?? 'https://parkatzero.pages.dev'
const CELLS = path.join('public', 'data', 'cells')
/** 이보다 적으면 페이지를 만들지 않는다. 내용이 얇으면 사람에게도 검색엔진에도 값이 없다. */
const MIN_LOTS = 5
/** 한 페이지에 싣는 최대 개수. 제주시는 1,400곳이 넘어 그대로 실으면 문서가 너무 커진다. */
const MAX_ROWS = 300
/*
 * 구조화 데이터에 담을 최대 개수.
 * ParkingFacility 노드 하나가 표의 한 줄보다 네 배쯤 무겁다. 300개를 다 담으면
 * 문서가 268KB 까지 부풀어 모바일 지표에 손해다. 사람이 읽는 표는 그대로 두고
 * 구조화 데이터만 줄인다 — 검색엔진에는 앞쪽 100개로도 이 페이지가 무엇인지 충분하다.
 */
const MAX_LD = 100

/*
 * 방문자 집계 스크립트(Cloudflare Web Analytics).
 *
 * 처음에는 index.html 에만 넣어서 홈 방문만 집계됐다. 검색으로 들어오는 사람은 대부분
 * 지역·상황 페이지에 바로 착지하는데, 그 272쪽에는 스크립트가 없어 한 명도 세지 않았다.
 * 토큰을 두 곳에 적지 않도록 빌드된 index.html 에서 그대로 떼어 와 함께 쓴다.
 */
let BEACON = ''

function extractBeacon(html: string): string {
  const at = html.indexOf('static.cloudflareinsights.com/beacon.min.js')
  if (at < 0) return ''
  const start = html.lastIndexOf('<script', at)
  const end = html.indexOf('</script>', at)
  if (start < 0 || end < 0) return ''
  return html.slice(start, end + '</script>'.length)
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

interface Lot {
  p: Parking
  freeLabel: string
  /** 조건 없이 늘 0원인가 */
  always: boolean
}

interface Region {
  sido: string
  sgg: string
  lots: Lot[]
}

/** 운영시간을 사람이 읽는 문장으로. */
function hoursLabel(p: Parking): string {
  const fmt = (r: Parking['hours']['weekday']) => {
    if (!r) return '미운영'
    if (r.allDay) return '24시간'
    const hh = (m: number) => String(Math.floor((m % 1440) / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
    return hh(r.open) + '~' + hh(r.close)
  }
  const w = fmt(p.hours.weekday)
  const s = fmt(p.hours.saturday)
  const h = fmt(p.hours.holiday)
  if (w === s && s === h) return w === '미운영' ? '운영시간 정보 없음' : '매일 ' + w
  return '평일 ' + w + ' · 토 ' + s + ' · 공휴일 ' + h
}

/*
 * 노상인데도 물리적으로 막히는 곳의 신호. freeCalc 의 판정과 같은 기준을 쓴다.
 */
const BARRIER_HINT = /차단기|차단봉|게이트|폐쇄|통제|출입\s*금지|진입\s*금지/

/**
 * 왜 무료인지 한 줄로. 없으면 빈 문자열.
 *
 * 특기사항에서 뽑는 규칙만 보면 <노상 징수시간 외 무료>가 통째로 빠진다.
 * 그 판정은 규칙이 아니라 운영시간 부재에서 나오기 때문이다(freeCalc 참고).
 * 실제로 그 탓에 밤에 0원인 노상 1,400곳이 지역 페이지에도, 상황 페이지에도
 * 실리지 않았다. 도심에서 공짜로 대는 가장 흔한 방법인데 목록에 없었던 것이다.
 */
function freeLabelOf(p: Parking): { label: string; always: boolean } {
  if (p.chargeType === '무료') return { label: '상시 무료', always: true }
  if (p.needsCheck) return { label: '', always: false }
  const all = extractFreeRules(p)
  // 무료 대상이 불분명한 곳은 대상 안내를 '무료' 목록의 근거로 삼지 않는다.
  const rules = all.some((r) => r.kind === 'targeted' && r.feeUnclear) ? all.filter((r) => r.kind !== 'targeted') : all
  if (rules.length > 0) {
    return { label: rules.map((r) => r.label).join(' · '), always: rules.some((r) => r.kind === 'always') }
  }
  // 징수시간이 하루를 다 덮지 않는 노상은 그 시간 밖에 0원이다.
  const limited = (['weekday', 'saturday', 'holiday'] as const).some((d) => {
    const r = p.hours[d]
    return !r || !r.allDay
  })
  if (p.type === '노상' && limited && !BARRIER_HINT.test(p.note ?? '')) {
    return { label: '운영시간 외 무료', always: false }
  }
  return { label: '', always: false }
}

async function collect(): Promise<{ regions: Map<string, Region>; referenceDate: string; totalLots: number }> {
  const regions = new Map<string, Region>()
  let referenceDate = ''
  let totalLots = 0

  for (const f of await readdir(CELLS)) {
    if (f.startsWith('holiday.') || !f.endsWith('.json')) continue
    const cell = JSON.parse(await readFile(path.join(CELLS, f), 'utf-8'))
    for (const raw of cell.data ?? []) {
      const ref = String(raw.referenceDate ?? '')
      if (ref > referenceDate) referenceDate = ref

      const region = parseRegion(raw.rdnmadr || raw.lnmadr)
      if (!region) continue
      const p = normalizeParking(raw, 0)
      if (!p) continue
      totalLots++

      const { label, always } = freeLabelOf(p)
      if (!label) continue // 무료 요소가 없는 곳은 이 페이지의 주제가 아니다

      const key = region.sido + '|' + region.sgg
      if (!regions.has(key)) regions.set(key, { sido: region.sido, sgg: region.sgg, lots: [] })
      regions.get(key)!.lots.push({ p, freeLabel: label, always })
    }
  }
  return { regions, referenceDate: referenceDate || new Date().toISOString().slice(0, 10), totalLots }
}

const STYLE = `
:root{--ink:#111827;--mute:#6b7280;--line:#e5e7eb;--free:#059669;--bg:#fff}
@media(prefers-color-scheme:dark){:root{--ink:#e5e7eb;--mute:#9ca3af;--line:#374151;--free:#34d399;--bg:#0b0f14}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:860px;margin:0 auto;padding:24px 20px 64px}
a{color:inherit}
h1{font-size:26px;line-height:1.3;margin:8px 0 4px}
h2{font-size:19px;margin:36px 0 10px;padding-top:16px;border-top:1px solid var(--line)}
.lead{color:var(--mute);margin:0 0 8px}
.cta{display:inline-block;margin:16px 0;padding:11px 18px;border-radius:10px;background:var(--free);color:#fff;text-decoration:none;font-weight:700}
table{width:100%;border-collapse:collapse;margin:8px 0 4px;font-size:14px}
th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--mute);font-weight:600;white-space:nowrap}
.free{color:var(--free);font-weight:700}
.warn{color:#b45309;font-weight:600}
@media(prefers-color-scheme:dark){.warn{color:#fbbf24}}
.nm{font-weight:600}
.links{margin:10px 0 0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:8px 14px}
.links a{color:var(--mute);text-decoration:none;font-size:14px}
.links a:hover{color:var(--ink);text-decoration:underline}
footer{margin-top:44px;padding-top:16px;border-top:1px solid var(--line);color:var(--mute);font-size:13px}
.scroll{overflow-x:auto}
`

/**
 * JSON-LD 를 <script> 로 감싼다.
 * 본문에 </script> 가 섞여 들어가 문서를 깨뜨리지 않도록 슬래시를 이스케이프한다.
 */
function jsonLd(data: unknown): string {
  return '\n<script type="application/ld+json">' + JSON.stringify(data).replace(/</g, '\\u003c') + '</script>'
}

/** 빵부스러기 — 검색결과에 경로가 함께 노출된다. */
function breadcrumb(trail: Array<{ name: string; path: string }>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((t, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: t.name,
      item: SITE + t.path,
    })),
  }
}

/*
 * 운영시간을 schema.org 형식으로.
 * 평일 칸은 월~금, 토요일 칸은 토요일, 공휴일 칸은 일요일과 공휴일에 대응한다
 * — 이 앱의 요일 구분(weekday/saturday/holiday)이 원래 그런 뜻이다.
 */
const DAY_MAP: Record<string, string[]> = {
  weekday: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
  saturday: ['Saturday'],
  holiday: ['Sunday', 'PublicHolidays'],
}

function openingHours(p: Parking) {
  const out: Array<Record<string, unknown>> = []
  for (const key of ['weekday', 'saturday', 'holiday'] as const) {
    const r = p.hours[key]
    if (!r) continue
    const hh = (m: number) =>
      String(Math.floor((m % 1440) / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
    out.push({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: DAY_MAP[key],
      opens: r.allDay ? '00:00' : hh(r.open),
      closes: r.allDay ? '23:59' : hh(r.close),
    })
  }
  return out
}

function parkingFacility(l: Lot, sido: string, sgg: string) {
  const node: Record<string, unknown> = {
    '@type': 'ParkingFacility',
    name: l.p.name,
    address: {
      '@type': 'PostalAddress',
      addressCountry: 'KR',
      addressRegion: sido,
      addressLocality: sgg || sido,
      streetAddress: l.p.address,
    },
    geo: { '@type': 'GeoCoordinates', latitude: l.p.lat, longitude: l.p.lng },
  }
  /*
   * isAccessibleForFree 는 조건 없이 늘 공짜일 때만 붙인다.
   * '토요일만 무료' 인 곳에 이걸 달면 검색결과가 언제나 무료라고 말하게 된다.
   */
  if (l.always && !l.p.restriction) node.isAccessibleForFree = true
  if (l.p.capacity > 0) node.maximumAttendeeCapacity = l.p.capacity
  const hours = openingHours(l.p)
  if (hours.length > 0) node.openingHoursSpecification = hours
  return node
}

function shell(opts: {
  title: string
  description: string
  canonical: string
  h1: string
  body: string
  extraHead?: string
  /** 상단 경로 표시. 상황 페이지는 '지역별' 밑이 아니라서 따로 준다. */
  crumb?: string
}): string {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(opts.description)}">
<link rel="canonical" href="${esc(opts.canonical)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(opts.description)}">
<meta property="og:url" content="${esc(opts.canonical)}">
<meta property="og:site_name" content="ParkAtZero">
<meta property="og:locale" content="ko_KR">
<!--
  공유 미리보기 이미지. 없으면 카카오톡·커뮤니티에 붙였을 때 카드가 비어 링크만 나온다.
  지역마다 따로 만들지 않고 하나를 함께 쓴다 — 제목·설명이 이미 지역별로 다르므로
  카드에서 구분이 되고, 217장을 만들면 배포물만 무거워진다.
-->
<meta property="og:image" content="${SITE}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.svg">
<style>${STYLE}</style>${opts.extraHead ?? ''}
</head>
<body><div class="wrap">
<p class="lead">${opts.crumb ?? '<a href="/">0원 주차</a> › <a href="/지역/">지역별</a>'}</p>
<h1>${esc(opts.h1)}</h1>
${opts.body}
<footer>
출처: 공공데이터포털 「전국주차장정보표준데이터」 외 · 공공누리 제1유형.<br>
요금·운영시간은 관리기관 고시를 따르며 현장과 다를 수 있습니다. 방문 전 확인하세요.
</footer>
</div>${BEACON}</body></html>
`
}

function regionPage(r: Region, siblings: Region[], referenceDate: string): string {
  const sorted = [...r.lots].sort((a, b) => {
    if (a.always !== b.always) return a.always ? -1 : 1
    return a.p.name.localeCompare(b.p.name, 'ko')
  })
  const shown = sorted.slice(0, MAX_ROWS)
  const alwaysCount = r.lots.filter((l) => l.always).length
  const condCount = r.lots.length - alwaysCount
  const where = r.sgg ? r.sido + ' ' + r.sgg : r.sido
  const name = r.sgg || r.sido

  const center = shown.length
    ? {
        lat: shown.reduce((s, l) => s + l.p.lat, 0) / shown.length,
        lng: shown.reduce((s, l) => s + l.p.lng, 0) / shown.length,
      }
    : null

  /*
   * 이용 제한을 반드시 같이 보여 준다.
   * '관광버스 전용 주차장' 이 요금은 0원이라고 그냥 '무료'로 실리면, 승용차로 찾아간
   * 사람은 대지도 못하고 돌아온다. 무료라고 잘못 안내하는 것과 다를 바 없다.
   */
  const rows = shown
    .map(
      (l) => `<tr>
<td class="nm">${esc(l.p.name)}</td>
<td class="${l.always ? 'free' : ''}">${esc(l.freeLabel)}</td>
<td>${l.p.restriction ? '<span class="warn">' + esc(l.p.restriction) + '</span>' : '누구나'}</td>
<td>${esc(hoursLabel(l.p))}</td>
<td>${esc(l.p.address)}</td>
</tr>`,
    )
    .join('\n')

  const restricted = r.lots.filter((l) => l.p.restriction).length

  const sibs = siblings
    .filter((s) => s.sgg !== r.sgg)
    .sort((a, b) => a.sgg.localeCompare(b.sgg, 'ko'))
    .map((s) => `<li><a href="${regionPath(s.sido, s.sgg)}">${esc(s.sgg)}</a></li>`)
    .join('')

  const desc =
    `${where}에서 주차요금을 받지 않는 주차장 ${r.lots.length}곳. ` +
    `상시 무료 ${alwaysCount}곳, 시간·요일에 따라 무료인 곳 ${condCount}곳. 이름·주소·무료 조건·운영시간을 정리했습니다.`

  const body = `
<p class="lead">${esc(desc)}</p>
${center ? `<a class="cta" href="/?lat=${center.lat.toFixed(5)}&amp;lng=${center.lng.toFixed(5)}&amp;z=13">지도에서 지금 무료인 곳 보기</a>` : ''}

<h2>${esc(name)}의 무료 주차장 ${r.lots.length}곳</h2>
${r.lots.length > shown.length ? `<p class="lead">이 가운데 ${shown.length}곳을 싣습니다. 나머지는 지도에서 볼 수 있습니다.</p>` : ''}
${restricted ? `<p class="lead">${restricted}곳은 버스·거주자 등 이용 대상이 정해져 있습니다. 아래 <b>이용</b> 칸을 확인하세요.</p>` : ''}
<div class="scroll"><table>
<thead><tr><th>주차장</th><th>무료 조건</th><th>이용</th><th>운영시간</th><th>주소</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>

${sibs ? `<h2>${esc(r.sido)}의 다른 지역</h2><ul class="links">${sibs}</ul>` : ''}
<p class="lead" style="margin-top:24px">데이터 기준 ${esc(referenceDate)}</p>
`
  const ld =
    jsonLd(
      breadcrumb([
        { name: '0원 주차', path: '/' },
        { name: '지역별', path: '/지역/' },
        { name: r.sido, path: regionPath(r.sido, '') },
        { name: name, path: regionPath(r.sido, r.sgg) },
      ]),
    ) +
    jsonLd({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: `${where} 무료 주차장`,
      numberOfItems: Math.min(shown.length, MAX_LD),
      itemListElement: shown.slice(0, MAX_LD).map((l, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: parkingFacility(l, r.sido, r.sgg),
      })),
    })

  return shell({
    // 세종처럼 시군구가 없는 곳은 name 과 sido 가 같아 '세종 — 세종' 이 된다.
    title:
      name === r.sido
        ? `${name} 무료 주차장 ${r.lots.length}곳 | 0원 주차`
        : `${name} 무료 주차장 ${r.lots.length}곳 — ${r.sido} | 0원 주차`,
    description: desc,
    canonical: SITE + regionPath(r.sido, r.sgg),
    h1: `${where} 무료 주차장`,
    body,
    extraHead: ld,
  })
}

function sidoPage(sido: string, regions: Region[], referenceDate: string, crosses: Situation[]): string {
  const total = regions.reduce((s, r) => s + r.lots.length, 0)
  const items = [...regions]
    .sort((a, b) => b.lots.length - a.lots.length)
    .map((r) => `<li><a href="${regionPath(r.sido, r.sgg)}">${esc(r.sgg || r.sido)} (${r.lots.length}곳)</a></li>`)
    .join('')

  /*
   * 이 시도의 교차 페이지로 가는 링크.
   *
   * 처음 만들 때 교차 페이지에서 시도 페이지로 가는 링크만 넣고 반대 방향을 빠뜨렸다.
   * 그래서 30쪽이 사이트맵에만 있고 링크로는 닿지 않는 고아 페이지가 됐다. 홈에서
   * 링크만 따라가 보니 273쪽 중 243쪽에만 닿았다. 사이트맵을 읽히지 못하는 동안에는
   * 발견될 방법이 아예 없다는 뜻이라, 크롤러가 걸어올 길을 열어 둔다.
   */
  const crossLinks = crosses.length
    ? `<h2>상황별로 보기</h2><ul class="links">` +
      crosses
        .map((c) => `<li><a href="${regionPath(sido, '')}${c.slug}/">${esc(sido)} ${esc(c.name)}</a></li>`)
        .join('') +
      `</ul>`
    : ''

  const desc = `${sido}에서 주차요금을 받지 않는 주차장 ${total}곳을 시·군·구별로 정리했습니다.`
  return shell({
    title: `${sido} 무료 주차장 ${total}곳 | 0원 주차`,
    description: desc,
    canonical: SITE + regionPath(sido, ''),
    h1: `${sido} 무료 주차장`,
    extraHead: jsonLd(
      breadcrumb([
        { name: '0원 주차', path: '/' },
        { name: '지역별', path: '/지역/' },
        { name: sido, path: regionPath(sido, '') },
      ]),
    ),
    body: `<p class="lead">${esc(desc)}</p><h2>시·군·구</h2><ul class="links">${items}</ul>
${crossLinks}
<p class="lead" style="margin-top:24px">데이터 기준 ${esc(referenceDate)}</p>`,
  })
}

function indexPage(bySido: Map<string, Region[]>, referenceDate: string): string {
  const total = [...bySido.values()].flat().reduce((s, r) => s + r.lots.length, 0)
  const items = [...bySido.entries()]
    .map(([sido, rs]) => ({ sido, n: rs.reduce((s, r) => s + r.lots.length, 0) }))
    .sort((a, b) => b.n - a.n)
    .map((x) => `<li><a href="${regionPath(x.sido, '')}">${esc(x.sido)} (${x.n}곳)</a></li>`)
    .join('')
  const desc = `전국에서 주차요금을 받지 않는 주차장 ${total}곳을 지역별로 정리했습니다.`
  return shell({
    title: `지역별 무료 주차장 — 전국 ${total}곳 | 0원 주차`,
    description: desc,
    canonical: SITE + '/지역/',
    h1: '지역별 무료 주차장',
    body: `<p class="lead">${esc(desc)}</p><h2>시·도</h2><ul class="links">${items}</ul>
<p class="lead" style="margin-top:24px">데이터 기준 ${esc(referenceDate)}</p>`,
  })
}

/**
 * 홈(index.html)의 #root 안에 들어갈 정적 소개.
 *
 * 앱은 자바스크립트로 그려져서 크롤러가 보는 본문이 <noscript> 몇 줄뿐이었다.
 * React 는 첫 렌더에서 #root 를 비우므로, 여기에 글을 넣어 두면 사용자에게는 앱이
 * 보이고 자바스크립트를 실행하지 않는 크롤러에게는 이 글이 보인다.
 *
 * 숫자는 데이터에서 뽑는다 — 손으로 적으면 다음 갱신에 바로 낡는다.
 */
function homeStatic(bySido: Map<string, Region[]>, totalLots: number, freeLots: number, referenceDate: string): string {
  const sidoLinks = [...bySido.entries()]
    .map(([sido, rs]) => ({ sido, n: rs.reduce((s, r) => s + r.lots.length, 0) }))
    .sort((a, b) => b.n - a.n)
    .map((x) => `<li><a href="${regionPath(x.sido, '')}">${esc(x.sido)} ${x.n}곳</a></li>`)
    .join('')

  return `<div class="pz-static" style="max-width:820px;margin:0 auto;padding:28px 20px 56px;font:16px/1.7 system-ui,-apple-system,'Segoe UI',sans-serif">
<h1 style="font-size:26px;line-height:1.3;margin:0 0 10px">0원 주차 — 지금 무료로 댈 수 있는 주차장</h1>
<p style="margin:0 0 14px">방문할 날짜와 시간을 고르면 <b>그 시간에 요금을 받지 않는 주차장만</b> 골라 보여줍니다. 회원가입도, 앱 설치도 필요 없습니다.</p>
<p style="margin:0 0 14px">전국 공영·민영 주차장 <b>${totalLots.toLocaleString('ko-KR')}곳</b>을 담고 있으며, 그중 <b>${freeLots.toLocaleString('ko-KR')}곳</b>은 시간대나 요일에 따라 요금을 받지 않습니다. 데이터 기준일 ${esc(referenceDate)}.</p>

<h2 style="font-size:19px;margin:28px 0 8px">어떻게 판단하나요</h2>
<p style="margin:0 0 10px">'무료'라고 적힌 것만 모으지 않습니다. 주차장마다 요일별 운영시간과 요금표를 읽어 <b>방문하려는 그 시각에 실제로 0원인지</b> 계산합니다.</p>
<ul style="margin:0 0 10px;padding-left:20px">
<li>노상주차장은 징수시간이 끝나면 요금을 받지 않습니다 — 그 시간대를 따로 계산합니다.</li>
<li>일요일·공휴일 무료는 한국천문연구원 특일 정보의 공휴일표로 판단합니다. 대체공휴일도 포함합니다.</li>
<li>지자체 조례의 주차요금표에 적힌 야간·공휴일 면제 조항을 반영합니다.</li>
<li>'최초 30분 무료'처럼 조건이 붙은 곳과 관광버스·거주자 전용처럼 이용 대상이 정해진 곳은 따로 구분해 표시합니다.</li>
</ul>

<h2 style="font-size:19px;margin:28px 0 8px">상황별로 보기</h2>
<ul style="margin:0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:8px 16px">${SITUATIONS.map((s) => `<li><a href="/${s.slug}/">${esc(s.name)}</a></li>`).join('')}</ul>

<h2 style="font-size:19px;margin:28px 0 8px">지역별로 보기</h2>
<ul style="margin:0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:8px 16px">${sidoLinks}</ul>
<p style="margin:12px 0 0"><a href="/지역/">전체 지역 목록 보기</a></p>

<p style="margin:28px 0 0;color:#6b7280;font-size:13px">
출처: 공공데이터포털 「전국주차장정보표준데이터」, 서울 열린데이터광장, 지자체 조례 및 관리기관 안내 · 공공누리 제1유형.<br>
요금·운영시간은 관리기관 고시를 따르며 현장과 다를 수 있습니다. 방문 전 확인하세요.
</p>
</div>`
}

/*
 * 상황별 페이지.
 *
 * 지역 페이지만으로는 "종로구 무료주차장" 계열 검색어에만 걸린다. 그런데 사람들은
 * "공휴일 무료주차장", "야간 무료 주차장" 처럼 <상황>으로도 찾는다. 재료는 같은데
 * 걸리는 검색어 집합이 완전히 다르다.
 *
 * 얇은 페이지를 늘리려는 게 아니다. 각 페이지는 <왜 그 시간에 공짜가 되는가>를
 * 제도로 설명하고(노상 징수시간·조례·공휴일 규정), 그 상황에 해당하는 곳을
 * 시·도별로 세어 지역 페이지로 이어 준다.
 */
interface Situation {
  slug: string
  name: string
  h1: string
  /** 이 상황을 대표하는 시각 */
  iso: string
  /** 왜 그때 공짜가 되는지 — 사람이 읽어서 알아야 할 내용 */
  why: string[]
}

const SITUATIONS: Situation[] = [
  {
    slug: '공휴일-무료주차장',
    name: '공휴일 무료 주차장',
    h1: '공휴일에 무료인 주차장',
    iso: '2026-12-25T14:00:00+09:00',
    why: [
      '상당수 지방자치단체가 조례로 공휴일에 주차요금을 받지 않는다. 「관공서의 공휴일에 관한 규정」이 정한 날이 기준이라 설날·추석 같은 음력 명절과 대체공휴일도 포함된다.',
      '이 목록은 한국천문연구원 특일 정보의 공휴일표로 판단한다. 대체공휴일과 임시공휴일까지 반영한다.',
      '근로자의 날(5월 1일)은 공휴일이 아니다. 유급휴일이지만 관공서는 정상 근무하고 공영주차장도 평일처럼 운영한다.',
    ],
  },
  {
    slug: '야간-무료주차장',
    name: '야간 무료 주차장',
    h1: '밤에 무료인 주차장',
    iso: '2026-09-07T22:00:00+09:00',
    why: [
      '노상주차장은 도로 노면에 그린 주차구획이라 차단기가 없다. 조례로 정한 징수시간에만 요금을 받고, 그 시간이 지나면 그대로 대도 0원이다. 도심에서 공짜로 대는 가장 흔한 방법이다.',
      '노외·부설주차장은 여기 넣지 않는다. 밤에 차단기로 닫히는 곳이 섞여 있는데 데이터만으로는 24시간 개방인지 야간 폐쇄인지 가릴 수 없다. 갔는데 못 대는 쪽이 더 나쁘다.',
      '아침에 징수가 다시 시작되면 그때부터 요금이 붙는다. 각 주차장 카드에 몇 시부터 유료인지 적어 두었다.',
    ],
  },
  {
    slug: '일요일-무료주차장',
    name: '일요일 무료 주차장',
    h1: '일요일에 무료인 주차장',
    iso: '2026-09-06T14:00:00+09:00',
    why: [
      '「관공서의 공휴일에 관한 규정」제2조는 일요일을 공휴일로 정한다. 그래서 공휴일 무료를 규정한 지자체에서는 일요일도 요금을 받지 않는 경우가 많다.',
      '다만 일요일만 따로 유료로 두는 곳도 있다. 관광지·전통시장 주변처럼 주말에 수요가 몰리는 곳이 그렇다.',
    ],
  },
  {
    slug: '토요일-무료주차장',
    name: '토요일 무료 주차장',
    h1: '토요일에 무료인 주차장',
    iso: '2026-09-05T14:00:00+09:00',
    why: [
      '토요일은 공휴일이 아니지만, 조례에서 평일보다 이른 시각에 징수를 끝내거나 아예 받지 않는 곳이 많다. 서울 노상주차장은 대개 토요일 15시에 징수가 끝난다.',
      '토요일 낮에는 유료지만 오후 늦게 무료로 풀리는 곳이 많으니, 방문 시각을 정확히 넣어 확인하는 편이 낫다.',
    ],
  },
  {
    slug: '24시간-무료주차장',
    name: '24시간 무료 주차장',
    h1: '언제 가도 무료인 주차장',
    iso: '2026-09-09T14:00:00+09:00',
    why: [
      '시간·요일과 관계없이 요금을 받지 않는 주차장이다. 대부분 공영주차장이고, 관공서·공원·전통시장에 딸린 곳이 많다.',
      '이용 대상이 정해진 곳은 뺐다. 관광버스 전용이나 거주자 전용은 요금이 0원이어도 승용차로 가면 대지 못한다.',
    ],
  },
]

/**
 * 상황별로 해당하는 주차장을 고른다.
 *
 * 시간 조건이 붙은 상황에서는 <상시 무료인 곳을 뺀다>. 넣으면 어느 페이지나
 * 같은 13,000곳이 실려 서로 닮은 문서가 되고, 검색엔진이 중복으로 걸러 낸다.
 * 무엇보다 사람에게 쓸모가 없다 — 늘 공짜인 곳은 '공휴일 무료'를 찾는 이유가 아니다.
 * 알고 싶은 건 <평소엔 돈을 내야 하는데 이때는 0원인 곳>이다.
 */
function pickForSituation(all: Lot[], s: Situation): Lot[] {
  const at = new Date(s.iso)
  if (s.slug === '24시간-무료주차장') return all.filter((l) => l.always && !l.p.restriction)

  return all.filter((l) => {
    if (l.always) return false // 상시 무료는 이 페이지의 주제가 아니다
    if (s.slug === '야간-무료주차장' && l.p.type !== '노상') return false
    return evaluate({ parking: l.p, visitStart: at, durationMin: 120 }).status === 'free'
  })
}

function situationPage(
  s: Situation,
  lots: Array<{ lot: Lot; sido: string; sgg: string }>,
  bySido: Map<string, Region[]>,
  referenceDate: string,
  /** 이 상황의 교차 페이지가 있는 시도. 표에서 그쪽으로 잇는다. */
  crossSidos: Set<string>,
): string {
  const bySidoCount = new Map<string, number>()
  for (const x of lots) bySidoCount.set(x.sido, (bySidoCount.get(x.sido) ?? 0) + 1)
  const ranked = [...bySidoCount.entries()].sort((a, b) => b[1] - a[1])

  const desc =
    (s.slug === '24시간-무료주차장'
      ? `전국에서 시간·요일과 관계없이 요금을 받지 않는 주차장 ${lots.length.toLocaleString('ko-KR')}곳. `
      : `평소에는 요금을 받지만 ${s.name.replace(' 무료 주차장', '')}에는 0원이 되는 주차장 ${lots.length.toLocaleString('ko-KR')}곳. `) +
    `시·도별로 정리했고, 이름·주소·무료 조건·운영시간을 함께 실었습니다.`

  const sidoRows = ranked
    .map(
      ([sido, n]) =>
        `<tr><td class="nm"><a href="${crossSidos.has(sido) ? regionPath(sido, '') + s.slug + '/' : regionPath(sido, '')}">${esc(sido)}</a></td><td class="free">${n.toLocaleString('ko-KR')}곳</td></tr>`,
    )
    .join('\n')

  /* 대표 목록은 시·도를 골고루 섞는다 — 한 지역이 표를 다 차지하면 쓸모가 없다 */
  const perSido = new Map<string, Array<{ lot: Lot; sido: string; sgg: string }>>()
  for (const x of lots) {
    if (!perSido.has(x.sido)) perSido.set(x.sido, [])
    perSido.get(x.sido)!.push(x)
  }
  const mixed: Array<{ lot: Lot; sido: string; sgg: string }> = []
  let round = 0
  while (mixed.length < 200 && round < 40) {
    let added = false
    for (const [, arr] of perSido) {
      if (arr[round]) {
        mixed.push(arr[round])
        added = true
      }
      if (mixed.length >= 200) break
    }
    if (!added) break
    round++
  }

  const rows = mixed
    .map(
      (x) => `<tr>
<td class="nm">${esc(x.lot.p.name)}</td>
<td class="${x.lot.always ? 'free' : ''}">${esc(x.lot.freeLabel)}</td>
<td>${x.lot.p.restriction ? '<span class="warn">' + esc(x.lot.p.restriction) + '</span>' : '누구나'}</td>
<td>${esc(hoursLabel(x.lot.p))}</td>
<td>${esc(x.lot.p.address)}</td>
</tr>`,
    )
    .join('\n')

  const others = SITUATIONS.filter((o) => o.slug !== s.slug)
    .map((o) => `<li><a href="/${o.slug}/">${esc(o.name)}</a></li>`)
    .join('')

  const body = `
<p class="lead">${esc(desc)}</p>
<a class="cta" href="/">지도에서 지금 무료인 곳 보기</a>

<h2>왜 그때 무료인가</h2>
${s.why.map((w) => `<p class="lead">${esc(w)}</p>`).join('\n')}

<h2>시·도별 ${lots.length.toLocaleString('ko-KR')}곳</h2>
<div class="scroll"><table>
<thead><tr><th>시·도</th><th>${esc(s.name.replace(' 주차장', ''))}</th></tr></thead>
<tbody>${sidoRows}</tbody></table></div>

<h2>주차장 목록</h2>
<p class="lead">지역이 한쪽으로 쏠리지 않도록 시·도별로 번갈아 ${mixed.length}곳을 실었습니다. 나머지는 지도나 지역 페이지에서 볼 수 있습니다.</p>
<div class="scroll"><table>
<thead><tr><th>주차장</th><th>무료 조건</th><th>이용</th><th>운영시간</th><th>주소</th></tr></thead>
<tbody>${rows}</tbody></table></div>

<h2>다른 상황으로 찾기</h2>
<ul class="links">${others}</ul>
<p class="lead" style="margin-top:8px"><a href="/지역/">지역별 목록 보기</a></p>
<p class="lead" style="margin-top:20px">데이터 기준 ${esc(referenceDate)}</p>
`
  void bySido
  return shell({
    title: `${s.name} ${lots.length.toLocaleString('ko-KR')}곳 — 전국 | 0원 주차`,
    description: desc,
    canonical: SITE + '/' + s.slug + '/',
    h1: s.h1,
    body,
    crumb: '<a href="/">0원 주차</a> › ' + esc(s.name),
    extraHead:
      jsonLd(
        breadcrumb([
          { name: '0원 주차', path: '/' },
          { name: s.name, path: '/' + s.slug + '/' },
        ]),
      ) +
      jsonLd({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: s.name,
        numberOfItems: Math.min(mixed.length, MAX_LD),
        itemListElement: mixed.slice(0, MAX_LD).map((x, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          item: parkingFacility(x.lot, x.sido, x.sgg),
        })),
      }),
  })
}

/*
 * 지역 × 상황 교차 페이지.
 *
 * "서울 공휴일 무료주차장" 처럼 지역과 상황을 함께 넣는 검색어가 많다. 그런데 지역
 * 페이지는 시간 조건을 안 따지고, 상황 페이지는 전국을 섞어 보여 준다. 둘 사이가
 * 비어 있어서 이 검색어에 걸릴 페이지가 없었다.
 *
 * 얇은 페이지를 늘리려는 게 아니다. 20곳 미만인 조합은 만들지 않는다 — 그 아래는
 * 대개 시군구 한두 곳에 쏠려 있어 지역 페이지와 내용이 거의 같아진다.
 */
const MIN_CROSS = 20

function crossPage(
  sido: string,
  s: Situation,
  rows: Array<{ lot: Lot; sido: string; sgg: string }>,
  alsoHere: Situation[],
  referenceDate: string,
): string {
  const n = rows.length.toLocaleString('ko-KR')
  const shortName = s.name.replace(' 주차장', '')

  /* 시군구별 분포 — 이 페이지에서만 나오는 숫자다 */
  const bySgg = new Map<string, number>()
  for (const x of rows) bySgg.set(x.sgg, (bySgg.get(x.sgg) ?? 0) + 1)
  const ranked = [...bySgg.entries()].sort((a, b) => b[1] - a[1])

  const desc =
    `${sido}에서 ${shortName}인 주차장 ${n}곳. 시·군·구별로 정리했고 ` +
    `이름·주소·무료 조건·운영시간을 함께 실었습니다.`

  const sggRows = ranked
    .map(
      ([sgg, c]) =>
        `<tr><td class="nm">${sgg ? `<a href="${regionPath(sido, sgg)}">${esc(sgg)}</a>` : esc(sido)}</td>` +
        `<td class="free">${c.toLocaleString('ko-KR')}곳</td></tr>`,
    )
    .join('\n')

  /* 목록도 시군구가 한쪽으로 쏠리지 않게 번갈아 싣는다 */
  const perSgg = new Map<string, Array<{ lot: Lot; sido: string; sgg: string }>>()
  for (const x of rows) {
    if (!perSgg.has(x.sgg)) perSgg.set(x.sgg, [])
    perSgg.get(x.sgg)!.push(x)
  }
  const mixed: Array<{ lot: Lot; sido: string; sgg: string }> = []
  for (let round = 0; mixed.length < MAX_ROWS; round++) {
    let added = false
    for (const [, arr] of perSgg) {
      if (arr[round]) {
        mixed.push(arr[round])
        added = true
      }
      if (mixed.length >= MAX_ROWS) break
    }
    if (!added) break
  }

  const listRows = mixed
    .map(
      (x) => `<tr>
<td class="nm">${esc(x.lot.p.name)}</td>
<td>${esc(x.sgg)}</td>
<td class="${x.lot.always ? 'free' : ''}">${esc(x.lot.freeLabel)}</td>
<td>${x.lot.p.restriction ? '<span class="warn">' + esc(x.lot.p.restriction) + '</span>' : '누구나'}</td>
<td>${esc(hoursLabel(x.lot.p))}</td>
<td>${esc(x.lot.p.address)}</td>
</tr>`,
    )
    .join('\n')

  const others = alsoHere
    .filter((o) => o.slug !== s.slug)
    .map((o) => `<li><a href="${regionPath(sido, '')}${o.slug}/">${esc(sido)} ${esc(o.name)}</a></li>`)
    .join('')

  const body = `
<p class="lead">${esc(desc)}</p>
<a class="cta" href="/">지도에서 지금 무료인 곳 보기</a>

<h2>왜 그때 무료인가</h2>
${s.why.map((w) => `<p class="lead">${esc(w)}</p>`).join('\n')}

<h2>시·군·구별 ${n}곳</h2>
<div class="scroll"><table>
<thead><tr><th>시·군·구</th><th>${esc(shortName)}</th></tr></thead>
<tbody>${sggRows}</tbody></table></div>

<h2>주차장 목록</h2>
<p class="lead">시·군·구가 한쪽으로 쏠리지 않도록 번갈아 ${mixed.length}곳을 실었습니다.${
    rows.length > mixed.length ? ` 나머지 ${(rows.length - mixed.length).toLocaleString('ko-KR')}곳은 지도나 시·군·구 페이지에서 볼 수 있습니다.` : ''
  }</p>
<div class="scroll"><table>
<thead><tr><th>주차장</th><th>시·군·구</th><th>무료 조건</th><th>이용</th><th>운영시간</th><th>주소</th></tr></thead>
<tbody>${listRows}</tbody></table></div>

<h2>${esc(sido)}의 다른 상황</h2>
<ul class="links">${others}</ul>

<h2>더 보기</h2>
<ul class="links">
<li><a href="/${s.slug}/">전국 ${esc(s.name)}</a></li>
<li><a href="${regionPath(sido, '')}">${esc(sido)} 전체 무료 주차장</a></li>
<li><a href="/지역/">지역별 목록</a></li>
</ul>
<p class="lead" style="margin-top:20px">데이터 기준 ${esc(referenceDate)}</p>
`

  return shell({
    title: `${sido} ${s.name} ${n}곳 | 0원 주차`,
    description: desc,
    canonical: SITE + regionPath(sido, '') + s.slug + '/',
    h1: `${sido}에서 ${s.h1.replace('인 주차장', '')}인 주차장`,
    crumb: `<a href="/">0원 주차</a> › <a href="/지역/">지역별</a> › <a href="${regionPath(sido, '')}">${esc(sido)}</a>`,
    body,
    extraHead:
      jsonLd(
        breadcrumb([
          { name: '0원 주차', path: '/' },
          { name: '지역별', path: '/지역/' },
          { name: sido, path: regionPath(sido, '') },
          { name: s.name, path: regionPath(sido, '') + s.slug + '/' },
        ]),
      ) +
      jsonLd({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: sido + ' ' + s.name,
        numberOfItems: Math.min(mixed.length, MAX_LD),
        itemListElement: mixed.slice(0, MAX_LD).map((x, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          item: parkingFacility(x.lot, x.sido, x.sgg),
        })),
      }),
  })
}

/**
 * 이 빌드가 한국 시각으로 판단하는지 확인한다.
 *
 * 상황별 페이지는 '평일 22시에 0원인가' 를 계산하는데 Date 는 실행 환경의 시간대를 쓴다.
 * UTC 러너에서 돌면 9시간이 밀려 밤이 낮으로 읽힌다. 실제로 그렇게 배포돼서
 * 야간 무료가 1,363곳이 아니라 4곳으로 나왔고 페이지가 통째로 빠졌다.
 * 조용히 틀리는 대신 큰 소리로 알린다.
 */
function assertKoreanTime(): void {
  // 한국은 서머타임이 없어 연중 UTC+9 다. getTimezoneOffset 은 분 단위이고 부호가 반대다.
  const offset = -new Date('2026-01-15T00:00:00Z').getTimezoneOffset()
  if (offset !== 540) {
    console.warn(
      '  ! 시간대가 한국(UTC+9)이 아닙니다 — 현재 UTC' +
        (offset >= 0 ? '+' : '') +
        (offset / 60).toFixed(0) +
        '. 상황별 페이지의 시각 판정이 어긋납니다. TZ=Asia/Seoul 로 실행하세요.',
    )
  }
}

async function main() {
  assertKoreanTime()
  const dist = process.argv[2] ?? 'dist'
  if (!existsSync(dist)) throw new Error(dist + ' 이 없습니다. vite build 뒤에 실행하세요.')

  BEACON = extractBeacon(await readFile(path.join(dist, 'index.html'), 'utf-8'))
  if (!BEACON) {
    console.warn('  ! index.html 에서 방문자 집계 스크립트를 찾지 못했습니다 — 정적 페이지는 집계되지 않습니다')
  }

  const { regions, referenceDate, totalLots } = await collect()

  const kept = [...regions.values()].filter((r) => r.lots.length >= MIN_LOTS)
  const dropped = regions.size - kept.length
  const bySido = new Map<string, Region[]>()
  for (const r of kept) {
    if (!bySido.has(r.sido)) bySido.set(r.sido, [])
    bySido.get(r.sido)!.push(r)
  }

  const written: Array<{ path: string; priority: string }> = []
  const write = async (p: string, html: string, priority: string) => {
    const dir = path.join(dist, ...p.split('/').filter(Boolean))
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'index.html'), html, 'utf-8')
    written.push({ path: p, priority })
  }

  /*
   * 상황·교차 페이지의 재료를 먼저 계산한다.
   *
   * 시도 페이지가 자기 교차 페이지로 링크를 걸어야 하는데, 예전에는 시도 페이지를 먼저
   * 쓰고 교차 페이지를 나중에 만들어서 그럴 수가 없었다. 그 결과 교차 30쪽이 사이트맵에만
   * 있고 링크로는 닿지 않는 고아가 됐다. 무엇을 만들지 먼저 정하고, 그다음에 쓴다.
   */
  const flat: Array<{ lot: Lot; sido: string; sgg: string }> = []
  for (const r of kept) for (const lot of r.lots) flat.push({ lot, sido: r.sido, sgg: r.sgg })

  const situationData: Array<{ s: Situation; rows: Array<{ lot: Lot; sido: string; sgg: string }> }> = []
  const crossRows: Array<{ sido: string; s: Situation; xs: Array<{ lot: Lot; sido: string; sgg: string }> }> = []

  for (const s of SITUATIONS) {
    const picked = pickForSituation(
      flat.map((x) => x.lot),
      s,
    )
    const set = new Set(picked)
    const rows = flat.filter((x) => set.has(x.lot))
    if (rows.length < 50) {
      console.warn('  ! ' + s.name + ' 은 ' + rows.length + '곳뿐이라 건너뜁니다')
      continue
    }
    situationData.push({ s, rows })

    /* 이 상황을 시도별로 쪼개 교차 페이지 재료로 모아 둔다 */
    const bySidoRows = new Map<string, Array<{ lot: Lot; sido: string; sgg: string }>>()
    for (const x of rows) {
      if (!bySidoRows.has(x.sido)) bySidoRows.set(x.sido, [])
      bySidoRows.get(x.sido)!.push(x)
    }
    for (const [sido, xs] of bySidoRows) {
      if (xs.length < MIN_CROSS) continue
      crossRows.push({ sido, s, xs })
    }
  }

  /*
   * 겹치는 조합을 떨어낸다.
   *
   * 「관공서의 공휴일에 관한 규정」제2조가 일요일을 공휴일로 정하기 때문에, 한 시도
   * 안에서 '공휴일'과 '일요일'의 주차장 집합이 거의 같아진다. 실제로 서울은 두 쪽이
   * 94.7% 같았고 인천·대전은 곳 수까지 똑같았다. 그대로 두면 서로 중복 페이지가 되어
   * 색인에서 빠지고 사이트 전체 평가도 깎인다.
   *
   * 그래서 곳 수가 많은 쪽을 남기고, 이미 남긴 쪽에 90% 이상 포함되는 조합은 버린다.
   * 전국 상황 페이지(/일요일-무료주차장/)는 여러 시도가 섞여 편차가 크므로 그대로 둔다.
   */
  const MAX_CROSS_OVERLAP = 0.9
  const lotKey = (x: { lot: Lot }) => x.lot.p.name + '|' + x.lot.p.address
  const bySidoCross = new Map<string, typeof crossRows>()
  for (const c of crossRows) {
    if (!bySidoCross.has(c.sido)) bySidoCross.set(c.sido, [])
    bySidoCross.get(c.sido)!.push(c)
  }
  const acceptedCross: typeof crossRows = []
  let droppedCross = 0
  for (const [, group] of bySidoCross) {
    const keptSets: Array<Set<string>> = []
    for (const c of [...group].sort((a, b) => b.xs.length - a.xs.length)) {
      const set = new Set(c.xs.map(lotKey))
      const redundant = keptSets.some((prev) => {
        let shared = 0
        for (const k of set) if (prev.has(k)) shared++
        return shared / set.size > MAX_CROSS_OVERLAP
      })
      if (redundant) {
        droppedCross++
        continue
      }
      keptSets.push(set)
      acceptedCross.push(c)
    }
  }
  crossRows.length = 0
  crossRows.push(...acceptedCross)
  if (droppedCross > 0) {
    console.log('  겹쳐서 버린 교차 조합 ' + droppedCross + '개 (기존 쪽에 ' + Math.round(MAX_CROSS_OVERLAP * 100) + '% 이상 포함)')
  }

  const hasCross = new Map<string, Situation[]>()
  for (const c of crossRows) {
    if (!hasCross.has(c.sido)) hasCross.set(c.sido, [])
    hasCross.get(c.sido)!.push(c.s)
  }

  /* 여기서부터 실제로 쓴다 */
  await write('/지역/', indexPage(bySido, referenceDate), '0.9')
  for (const [sido, rs] of bySido) {
    /*
     * 세종특별자치시는 아래에 시·군·구가 없다. 그래서 시도 페이지와 지역 페이지의
     * 경로가 /지역/세종특별자치시/ 로 똑같아져 사이트맵에 같은 주소가 두 번 실렸다.
     * 이럴 때는 목차 격인 시도 페이지를 건너뛴다 — 주차장 목록이 든 쪽이 쓸모 있다.
     */
    const collides = rs.some((r) => r.sgg === '')
    if (!collides) await write(regionPath(sido, ''), sidoPage(sido, rs, referenceDate, hasCross.get(sido) ?? []), '0.8')
    for (const r of rs) await write(regionPath(r.sido, r.sgg), regionPage(r, rs, referenceDate), '0.7')
  }

  /*
   * 홈의 자리 표시를 실제 글로 바꾼다. 자리 표시가 없으면(구조가 바뀌었으면) 조용히
   * 넘어가지 않고 알린다 — 모르는 사이에 홈이 다시 빈 페이지가 되면 안 된다.
   */
  const indexFile = path.join(dist, 'index.html')
  const freeLots = [...regions.values()].reduce((s, r) => s + r.lots.length, 0)
  const html = await readFile(indexFile, 'utf-8')
  if (html.includes('<!--HOME_STATIC-->')) {
    await writeFile(
      indexFile,
      html.replace('<!--HOME_STATIC-->', homeStatic(bySido, totalLots, freeLots, referenceDate)),
      'utf-8',
    )
    console.log('홈 정적 소개 주입: 전국 ' + totalLots + '곳 / 무료 요소 ' + freeLots + '곳')
  } else {
    console.warn('  ! index.html 에 <!--HOME_STATIC--> 자리 표시가 없습니다 — 홈은 그대로 둡니다')
  }

  for (const { s, rows } of situationData) {
    const crossSidos = new Set(crossRows.filter((c) => c.s.slug === s.slug).map((c) => c.sido))
    await write('/' + s.slug + '/', situationPage(s, rows, bySido, referenceDate, crossSidos), '0.85')
    console.log('상황 페이지: ' + s.name + ' ' + rows.length + '곳')
  }

  for (const c of crossRows) {
    await write(
      regionPath(c.sido, '') + c.s.slug + '/',
      crossPage(c.sido, c.s, c.xs, hasCross.get(c.sido) ?? [], referenceDate),
      '0.75',
    )
  }
  console.log(
    '교차 페이지 ' + crossRows.length + '개 (시도 ' + hasCross.size + ' x 상황) · ' +
      MIN_CROSS + '곳 이상인 조합만',
  )

  await writeFile(path.join(dist, 'region-pages.json'), JSON.stringify(written, null, 1), 'utf-8')
  const listedLots = kept.reduce((s, r) => s + r.lots.length, 0)
  console.log(
    '지역 페이지 ' + written.length + '개 (시도 ' + bySido.size + ' · 시군구 ' + kept.length + ')' +
      ' · 실린 주차장 ' + listedLots + '곳 · ' + MIN_LOTS + '곳 미만이라 건너뛴 지역 ' + dropped + '개',
  )
}

main().catch((err) => {
  console.error('✗ 실패:', err.message)
  process.exit(1)
})
