import { memo } from 'react'
import { motion } from 'framer-motion'
import { CircleParking, Footprints, Tag, TriangleAlert } from 'lucide-react'
import type { ResultItem } from '@/lib/query'
import { cn } from '@/lib/cn'
import { formatDistance } from '@/lib/geo'
import { formatMoney, summarizePerks } from '@/lib/freeCalc'
import { statusStyle } from '@/lib/statusStyle'
import { StatusBadge } from './StatusBadge'
import { NaviQuickButton } from './NaviButtons'
import type { LiveOccupancy } from '@/lib/liveOccupancy'

interface Props {
  item: ResultItem
  selected: boolean
  onSelect: (id: string) => void
  index: number
  /** 지금 비어 있는 면수. 서울 72곳만 값이 온다. */
  live?: LiveOccupancy
}

/**
 * 목록의 기본 단위.
 * 좌측 컬러 바 → 뱃지 → 요금 한 줄 순으로 시선이 흐르도록 배치했다.
 * 스크롤 성능을 위해 memo 로 감싸고, 리스트가 길어져도 프레임이 흔들리지 않게 애니메이션은 진입 1회만 준다.
 */
export const ParkingCard = memo(function ParkingCard({ item, selected, onSelect, index, live }: Props) {
  const { parking, evaluation, distanceKm } = item
  const style = statusStyle(evaluation.status)

  // 이미 무료인 곳에 '구매 시 무료' 를 또 붙이면 소음이다. 유료·조건부일 때만 띄운다.
  const perk = evaluation.status === 'free' ? null : summarizePerks(evaluation.targetedRules)

  // 문을 닫은 곳은 계산상 0원이지만 댈 수 없으므로 금액을 보여 주지 않는다.
  const closed = evaluation.status === 'closed'
  const costLabel = closed
    ? '—'
    : evaluation.cost === null
      ? '요금 미상'
      : evaluation.cost === 0
        ? '0원'
        : formatMoney(evaluation.cost)

  return (
    <motion.article
      data-testid="parking-card"
      data-parking-id={parking.id}
      data-status={evaluation.status}
      data-selected={selected ? 'true' : 'false'}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, delay: Math.min(index, 8) * 0.022, ease: [0.16, 1, 0.3, 1] }}
      onClick={() => onSelect(parking.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(parking.id)
        }
      }}
      aria-pressed={selected}
      className={cn(
        'group relative cursor-pointer overflow-hidden rounded-2xl border bg-surface-raised/70 pl-4 pr-3 py-3.5 transition-all duration-200',
        'hover:-translate-y-0.5 hover:shadow-glass dark:hover:shadow-glass-dark',
        selected
          ? 'border-brand-400/70 bg-brand-500/[0.06] shadow-glass dark:shadow-glass-dark'
          : 'border-hairline/70',
      )}
    >
      {/* 상태 컬러 바 — 목록을 훑을 때 색만으로 판단되게 하는 장치 */}
      <span className={cn('absolute inset-y-0 left-0 w-1', style.accent)} aria-hidden />

      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={evaluation.status} label={evaluation.badge} />
            {perk && (
              /*
               * 조건부 혜택.
               *
               * "1만원 이상 구매시 2시간 무료" 는 누구에게나 적용되지 않아 요금 계산에서는
               * 빼 두지만, 마트·카페 주차장에서는 이게 실제로 가장 쓸모 있는 정보다.
               * 요금은 정직하게 매기고 조건은 따로 보여 준다.
               */
              <span
                data-testid="card-perk"
                className="pz-chip bg-brand-500/12 text-brand-700 dark:text-brand-300"
                title="조건을 채우면 무료가 되는 혜택이 있습니다. 상세에서 조건을 확인하세요."
              >
                <Tag className="h-3 w-3" strokeWidth={2.4} />
                {perk}
              </span>
            )}
            {evaluation.estimated && (
              <span className="pz-chip bg-ink/[0.06] text-ink-mute" title="원본 데이터가 불완전해 일부 값을 추정했습니다">
                <TriangleAlert className="h-3 w-3" strokeWidth={2.4} />
                추정
              </span>
            )}
          </div>

          <h3
            data-testid="card-name"
            className="mt-2 truncate text-[15px] font-bold leading-tight tracking-[-0.01em] text-ink"
          >
            {parking.name}
          </h3>

          <p data-testid="card-headline" className="mt-1 truncate text-[13px] font-medium text-ink-soft">
            {evaluation.headline}
          </p>

          {/*
            무료가 언제 끝나는지 카드에서 바로 보이게 한다.
            야간에 노상을 찾는 사람은 아침까지 그대로 두는 일이 흔한데, '0원' 만 보고
            두었다가 징수가 시작되면 요금이 붙는다. 상세를 열지 않아도 알아야 한다.
          */}
          {evaluation.freeUntilLabel && (
            <p data-testid="card-free-until" className="mt-0.5 truncate text-[12px] font-semibold text-amber-600 dark:text-amber-400">
              {evaluation.freeUntilLabel}
            </p>
          )}

          <div className="mt-2 flex items-center gap-2.5 text-[11.5px] font-semibold text-ink-mute">
            <span className="flex items-center gap-1 tnum">
              <Footprints className="h-3.5 w-3.5" strokeWidth={2.4} />
              {formatDistance(distanceKm)}
            </span>
            {parking.capacity > 0 && (
              <span className="flex items-center gap-1 tnum">
                <CircleParking className="h-3.5 w-3.5" strokeWidth={2.4} />
                {parking.capacity}면
              </span>
            )}
            {live && (
              /*
               * 지금 비어 있는 면수. 0 일 때 '여유 0면' 이라고 쓰면 한눈에 안 들어온다.
               * 사용자가 망원에서 겪은 것이 바로 이 경우라 말을 바꿔 준다.
               */
              <span
                className={cn(
                  'flex items-center gap-1 tnum font-bold',
                  live.free > 0 ? 'text-free-600' : 'text-conditional-600',
                )}
              >
                {live.free > 0 ? '여유 ' + live.free + '면' : '자리 없음'}
              </span>
            )}
            <span className="truncate">{parking.ownership} · {parking.type}</span>
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-2">
          <span
            data-testid="card-cost"
            className={cn(
              'tnum text-[15px] font-extrabold tracking-[-0.02em]',
              evaluation.cost === 0 && !closed ? 'text-free-600 dark:text-free-400' : 'text-ink',
            )}
          >
            {costLabel}
          </span>
          <NaviQuickButton target={{ name: parking.name, lat: parking.lat, lng: parking.lng }} />
        </div>
      </div>
    </motion.article>
  )
})
