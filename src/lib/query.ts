import type { Evaluation, Parking, ParkingStatus } from '@/types/parking'
import { evaluate, STATUS_ORDER } from './freeCalc'
import { haversineKm, type LatLng } from './geo'
import { searchKey } from '@/data/landmarks'

export type StatusFilter = 'all' | 'free' | 'freeish'
export type OwnershipFilter = 'all' | '공영' | '민영'
export type SortKey = 'smart' | 'distance' | 'cost'

/** 내가 몰고 갈 차. 전용 구획을 걸러내는 기준이 된다. */
export type VehicleFilter = 'car' | 'light' | 'ev' | 'bus' | 'truck' | 'bike' | 'any'

/*
 * 전용 구획은 그 차를 가진 사람에게만 답이다.
 *
 * 남산 소파로 '관광버스 전용' 2면짜리 구간이 승용차 운전자의 '조건부 무료' 목록에 섞여
 * 있으면 목록이 못 쓰게 된다. 거주자우선·월정기 구획은 어떤 차종을 골라도 방문자가
 * 댈 수 없으므로 'any'(전용 포함) 를 고를 때만 보인다.
 */
const VEHICLE_ALLOWS: Record<VehicleFilter, RegExp | null> = {
  car: null,
  light: /경차/,
  ev: /전기차/,
  bus: /버스/,
  truck: /화물/,
  bike: /이륜|오토바이/,
  any: /./,
}

/** 이 이용 제한을 선택한 차량으로 통과할 수 있는가. 제한이 없으면 언제나 통과. */
export function allowsVehicle(restriction: string | undefined, vehicle: VehicleFilter): boolean {
  if (!restriction) return true
  const allowed = VEHICLE_ALLOWS[vehicle]
  return allowed ? allowed.test(restriction) : false
}

export interface QueryState {
  keyword: string
  visitStart: Date
  durationMin: number
  center: LatLng
  radiusKm: number
  status: StatusFilter
  ownership: OwnershipFilter
  vehicle: VehicleFilter
  sort: SortKey
}

export interface ResultItem {
  parking: Parking
  evaluation: Evaluation
  distanceKm: number
}

export interface ResultSummary {
  total: number
  free: number
  conditional: number
  paid: number
  closed: number
}

/** 로컬 기준 'YYYY-MM-DD'. toISOString 은 UTC 라 자정 근처에서 하루가 밀린다. */
export function ymd(d: Date): string {
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  )
}

function matchesKeyword(p: Parking, key: string): boolean {
  if (!key) return true
  return (
    searchKey(p.name).includes(key) ||
    searchKey(p.address).includes(key) ||
    searchKey(p.managedBy ?? '').includes(key)
  )
}

/** 상태 필터만 따로 적용한다. 필터칩 숫자는 필터 적용 전 결과로 세야 하기 때문. */
export function filterByStatus(items: ResultItem[], filter: StatusFilter): ResultItem[] {
  if (filter === 'all') return items
  return items.filter((it) => passesStatus(it.evaluation.status, filter))
}

function passesStatus(status: ParkingStatus, filter: StatusFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'free') return status === 'free'
  return status === 'free' || status === 'conditional'
}

/**
 * 화면에 뿌릴 최종 결과를 만든다.
 *
 * 반경 필터를 먼저 적용해 evaluate() 호출 수를 줄인다 — 전국 데이터(수만 건)를 다 평가하면
 * 시간 슬라이더를 움직일 때마다 프레임이 떨어진다.
 */
export function buildResults(parkings: Parking[], q: QueryState): ResultItem[] {
  const key = searchKey(q.keyword)
  const items: ResultItem[] = []

  const visitYmd = ymd(q.visitStart)

  for (const p of parkings) {
    /*
     * 특정 날짜에만 여는 주차장은 그날에만 보여 준다.
     *
     * 설·추석 연휴에만 개방하는 학교 운동장·공공기관 주차장이 전국에 1만 곳 있다.
     * 평소에는 일반인이 못 대는 곳이라 연중 지도에 띄우면 '가 봤더니 막혀 있다'가 되고,
     * 정작 연휴에는 가장 쓸모 있는 정보다. 그래서 날짜로 켜고 끈다.
     */
    if (p.openDates && !p.openDates.includes(visitYmd)) continue

    const distanceKm = haversineKm(q.center, p)
    // 키워드 검색 중에는 반경을 넓게 본다 — "속초"를 검색했는데 반경 3㎞로 잘리면 곤란하다.
    const withinRadius = key ? distanceKm <= Math.max(q.radiusKm, 400) : distanceKm <= q.radiusKm
    if (!withinRadius) continue
    if (!matchesKeyword(p, key)) continue
    if (q.ownership !== 'all' && p.ownership !== q.ownership) continue

    const evaluation = evaluate({ parking: p, visitStart: q.visitStart, durationMin: q.durationMin })
    // 전용 구획은 그 차를 고른 사람에게만 보여 준다. 필터칩 숫자도 여기서 함께 걸러진다.
    if (!allowsVehicle(evaluation.restriction, q.vehicle)) continue
    items.push({ parking: p, evaluation, distanceKm })
  }

  return sortResults(items, q.sort)
}

export function sortResults(items: ResultItem[], sort: SortKey): ResultItem[] {
  const sorted = [...items]

  if (sort === 'distance') {
    sorted.sort((a, b) => a.distanceKm - b.distanceKm)
    return sorted
  }

  if (sort === 'cost') {
    sorted.sort((a, b) => {
      // 문을 닫은 곳의 0원은 '공짜'가 아니다. 요금 미상보다도 뒤로 보낸다.
      const price = ({ evaluation: e }: ResultItem) =>
        e.status === 'closed' ? Number.POSITIVE_INFINITY : (e.cost ?? Number.MAX_SAFE_INTEGER)
      const ac = price(a)
      const bc = price(b)
      if (ac !== bc) return ac - bc
      return a.distanceKm - b.distanceKm
    })
    return sorted
  }

  // smart: 무료 → 조건부 → 유료 순, 같은 등급 안에서는 가까운 순.
  sorted.sort((a, b) => {
    const rank = STATUS_ORDER[a.evaluation.status] - STATUS_ORDER[b.evaluation.status]
    if (rank !== 0) return rank
    return a.distanceKm - b.distanceKm
  })
  return sorted
}

export function summarize(items: ResultItem[]): ResultSummary {
  const summary: ResultSummary = { total: items.length, free: 0, conditional: 0, paid: 0, closed: 0 }
  for (const it of items) {
    switch (it.evaluation.status) {
      case 'free':
        summary.free++
        break
      case 'conditional':
        summary.conditional++
        break
      case 'paid':
      case 'unknown':
        summary.paid++
        break
      case 'closed':
        summary.closed++
        break
    }
  }
  return summary
}

/** 검색 자동완성에 쓸 주차장 후보 */
export function suggestParkings(parkings: Parking[], keyword: string, limit = 5): Parking[] {
  const key = searchKey(keyword)
  if (key.length < 1) return []

  const starts: Parking[] = []
  const contains: Parking[] = []

  for (const p of parkings) {
    const name = searchKey(p.name)
    if (name.startsWith(key)) starts.push(p)
    else if (name.includes(key) || searchKey(p.address).includes(key)) contains.push(p)
    if (starts.length >= limit) break
  }

  return [...starts, ...contains].slice(0, limit)
}
