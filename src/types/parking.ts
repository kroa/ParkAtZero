/** 요일 구분 — 공공데이터 '전국주차장표준데이터' 의 운영시간 컬럼 구성과 1:1 대응한다. */
export type DayType = 'weekday' | 'saturday' | 'holiday'

/**
 * 선택한 방문 시간 기준의 최종 판정.
 * - free        : 초록. 방문 구간 전체가 조건 없이 0원.
 * - conditional : 주황. 0원이지만 조건이 붙음(시간제한/대상제한) 또는 일부 구간만 무료.
 * - paid        : 회색. 해당 시간대는 유료.
 * - closed      : 회색(어둡게). 운영시간 외.
 * - unknown     : 요금 정보 부족으로 계산 불가.
 */
export type ParkingStatus = 'free' | 'conditional' | 'paid' | 'closed' | 'unknown'

/** 하루 안에서의 운영 구간. 분 단위(0=00:00). close 가 open 보다 작으면 자정을 넘긴다. */
export interface OperRange {
  /** 00:00 기준 경과 분 */
  open: number
  /** 00:00 기준 경과 분. 자정을 넘기는 경우 open 보다 큰 값으로 정규화(예: 익일 02:00 → 1560) */
  close: number
  /** 0000-2400 처럼 사실상 24시간 개방인 경우 */
  allDay: boolean
}

export interface ParkingFee {
  /** 기본 주차 시간(분) */
  basicTime: number
  /** 기본 요금(원) */
  basicCharge: number
  /** 추가 단위 시간(분) */
  addTime: number
  /** 추가 단위 요금(원) */
  addCharge: number
  /** 1일 주차권 적용 시간(분) */
  dayTicketTime?: number
  /** 1일 주차권 요금(원) — 요금 상한(cap)으로 사용 */
  dayTicket?: number
  /** 월 정기권 요금(원) */
  monthTicket?: number
}

/** 앱 전체가 사용하는 정규화된 주차장 레코드. */
export interface Parking {
  id: string
  name: string
  /** 노상/노외/부설 */
  type: string
  /** 공영/민영 */
  ownership: string
  address: string
  lat: number
  lng: number
  capacity: number
  /** 무료 / 유료 / 혼합 / 알수없음 */
  chargeType: '무료' | '유료' | '혼합' | '알수없음'
  /** 운영요일 원문(평일+토요일+공휴일 / 매일 등) */
  operDay?: string
  hours: {
    weekday: OperRange | null
    saturday: OperRange | null
    holiday: OperRange | null
  }
  fee: ParkingFee
  /** 특기사항 — '최초 30분 무료', '19시 이후 무료' 같은 조건부 무료 정보의 주 출처 */
  note?: string
  /**
   * 일반 차량이 댈 수 없는 이유 (예: '관광버스 전용').
   * 특기사항에서 읽거나, 원본이 비어 있으면 보정표(data/corrections.ts)에서 채운다.
   */
  restriction?: string
  /**
   * 실시간 주차대수를 물어볼 수 있는 곳인가.
   *
   * 서울시 주차정보안내시스템이 2~3분 주기로 갱신하는 곳만 true 다(서울 72곳).
   * 대수 자체는 여기 담지 않는다 — 빌드 시점 값은 배포되는 순간 낡는다.
   * 화면에 보이는 곳만 /api/live 로 그때그때 물어본다.
   */
  live?: boolean
  /** 요금·운영시간을 공식 안내로 확인하지 못해 무료로도 요금으로도 단정하지 않는 곳 */
  needsCheck?: boolean
  /**
   * 일요일·공휴일이 운영시간 칸(하나뿐)으로 표현되지 않는 곳.
   * free = 무료개방, closed = 미개방, check = 공식 안내에 없어 확인 필요.
   */
  sunday?: 'free' | 'check'
  publicHoliday?: 'free' | 'closed' | 'check'
  tel?: string
  /**
   * 이 레코드가 표준데이터가 아니라 보완표(data/supplements.json)에서 온 경우의 확인 출처.
   * 공공누리 출처 표시는 행정안전부 표준데이터에만 해당하므로, 이런 레코드는 상세 화면이
   * 출처를 따로 밝혀야 한다.
   */
  sourceUrl?: string
  /** 그 출처를 확인한 날짜 (YYYY-MM-DD) */
  sourceVerifiedOn?: string
  /**
   * 특정 날짜에만 여는 주차장. 'YYYY-MM-DD' 목록.
   *
   * 설·추석 연휴에만 개방하는 학교 운동장·공공기관 주차장이 전국에 1만 곳 있다
   * (행정안전부 「전국 명절 무료주차장 현황」). 평소에는 일반인이 못 대는 곳이라
   * 연중 지도에 띄우면 안 되고, 연휴에는 가장 쓸모 있는 정보다.
   * 이 값이 있으면 방문 날짜가 목록에 있을 때만 결과에 넣는다.
   */
  openDates?: string[]
  payment?: string
  managedBy?: string
  updatedAt?: string
  /** 계산 중 거리 캐시(㎞). 데이터 원본에는 없음. */
  distanceKm?: number
}

/** 특기사항/요금 필드에서 추출한 '무료 규칙' */
export type FreeRule =
  | { kind: 'always'; label: string }
  /** 최초 N분 무료 — 그 시간만큼은 과금 대상에서 빠진다 */
  | { kind: 'grace'; minutes: number; label: string }
  /**
   * 면제시간(회차시간) — N분 안에 나가면 전액 무료, 넘기면 처음부터 과금된다.
   * grace 와 달리 시간을 빼 주지 않는다. 한강공원 주차장의 EXMPTN_HR 이 이것이다.
   */
  | { kind: 'exempt'; minutes: number; label: string }
  /** 하루 중 특정 시간대 무료 (분 단위, to 가 from 보다 작으면 자정 넘김) */
  | { kind: 'window'; from: number; to: number; days?: DayType[]; label: string; inferred?: boolean }
  /** 특정 요일 전일 무료 */
  | { kind: 'dayType'; days: DayType[]; label: string }
  /**
   * 특정 '요일' 전일 무료 (0=일 … 6=토).
   *
   * dayType 의 'holiday' 는 일요일과 공휴일을 함께 묶는다. 그런데 조례에는
   * "일요일은 운영하지 아니한다"면서 공휴일에는 요금을 받는 곳이 있다
   * (부산 영도구·부산진구·연제구). 특기사항에 '일요일'만 적힌 곳도 전국 93곳인데,
   * 그것을 공휴일까지 무료로 읽으면 설·추석에 유료인 곳을 공짜라고 안내하게 된다.
   */
  | { kind: 'weekdays'; days: number[]; label: string }
  /** 특정 대상만 무료(경차/장애인/저공해 등) — 모두에게 적용되지 않음 */
  /* feeUnclear: 요금표의 '기본 N분 0원'이 이 대상만의 몫일 수 있어 무료로도 요금으로도 단정하지 않는다. */
  | { kind: 'targeted'; target: string; label: string; feeUnclear?: boolean }

export interface FreeSegment {
  /** 방문 구간 시작으로부터의 오프셋(분) */
  start: number
  end: number
  rule: FreeRule
}

export interface Evaluation {
  status: ParkingStatus
  /** 뱃지에 그대로 찍히는 짧은 문구 */
  badge: string
  /** 카드 본문 한 줄 요약 */
  headline: string
  /** 방문 구간 총 길이(분) */
  totalMinutes: number
  /** 그 중 무료로 커버되는 분 */
  freeMinutes: number
  /** 예상 결제 금액(원). null = 계산 불가 */
  cost: number | null
  /** 요금 계산에 사용한 과금 대상 분 */
  chargeableMinutes: number
  /** 적용된 무료 규칙 */
  appliedRules: FreeRule[]
  /** 대상 한정(경차 등) 안내 */
  targetedRules: FreeRule[]
  /** 사용자에게 보여줄 근거 목록 */
  reasons: string[]
  /** 지금은 유료지만 이 시각부터 무료 (Date) */
  nextFreeAt: Date | null
  /** 무료가 끝나는 시각 (Date) */
  freeUntil: Date | null
  /**
   * 무료가 끝나는 시각을 카드에 한 줄로 보여줄 문구. 없으면 null.
   * '내일'·요일 판단에 방문 시각이 필요해 판정 쪽에서 만들어 넘긴다.
   */
  freeUntilLabel: string | null
  dayType: DayType
  isOpen: boolean
  /** 요금 상세를 추정으로 계산했는지 여부 */
  estimated: boolean
  /** 특정 차종·대상 전용이라 일반 차량은 댈 수 없는 경우의 라벨 (예: '관광버스 전용') */
  restriction?: string
}
