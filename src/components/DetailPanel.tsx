import { motion } from 'framer-motion'
import {
  CalendarClock,
  CircleParking,
  Info,
  MapPin,
  Phone,
  Receipt,
  TriangleAlert,
  Wallet,
  X,
  Tag,
} from 'lucide-react'
import type { OperRange, Parking } from '@/types/parking'
import type { ResultItem } from '@/lib/query'
import { cn } from '@/lib/cn'
import { formatDistance } from '@/lib/geo'
import { describeFee, formatMoney, DAY_TYPE_LABEL } from '@/lib/freeCalc'
import { formatMinuteOfDay, formatDurationShort } from '@/lib/timeRules'
import { statusStyle } from '@/lib/statusStyle'
import { StatusBadge } from './StatusBadge'
import { NaviButtons } from './NaviButtons'

interface Props {
  item: ResultItem
  /** 예시 데이터로 동작 중인지 — 출처 표기를 가르는 값 */
  isSample: boolean
  onClose: () => void
  className?: string
}

function rangeLabel(range: OperRange | null): string {
  if (!range) return '미운영'
  if (range.allDay) return '24시간'
  return formatMinuteOfDay(range.open) + ' ~ ' + formatMinuteOfDay(range.close)
}

/** 일요일과 공휴일이 다르게 운영되는 곳은 '미운영'이나 시간 하나로 뭉뚱그리지 않는다. */
function holidayLabel(p: Parking): string {
  const range = p.hours.holiday
  if (!range && (p.sunday === 'check' || p.publicHoliday === 'check')) return '확인 필요'
  if (p.publicHoliday === 'closed') return '일요일 ' + rangeLabel(range) + ' · 공휴일 미운영'
  return rangeLabel(range)
}

export function DetailPanel({ item, isSample, onClose, className }: Props) {
  const { parking, evaluation, distanceKm } = item
  const style = statusStyle(evaluation.status)

  // 조건부 혜택 원문. 요금에는 반영하지 않고 그대로 옮겨 보여 준다.
  const perks = evaluation.targetedRules.map((r) => r.label)

  const closed = evaluation.status === 'closed'
  const costLabel = closed
    ? '—'
    : evaluation.cost === null
      ? '계산 불가'
      : evaluation.cost === 0
        ? '0원'
        : formatMoney(evaluation.cost)

  return (
    <motion.section
      data-testid="detail-panel"
      data-parking-id={parking.id}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 16 }}
      transition={{ type: 'spring', stiffness: 320, damping: 32 }}
      className={cn('glass-strong glass-shine relative overflow-hidden rounded-3xl', className)}
      aria-label={parking.name + ' 상세 정보'}
    >
      <span className={cn('absolute inset-x-0 top-0 h-1', style.accent)} aria-hidden />

      <div className="flex items-start gap-3 px-5 pt-5">
        <div className="min-w-0 flex-1">
          <StatusBadge status={evaluation.status} label={evaluation.badge} size="md" />
          <h2 className="mt-2.5 text-[19px] font-extrabold leading-tight tracking-[-0.02em] text-ink">
            {parking.name}
          </h2>
          <p className="mt-1.5 flex items-start gap-1.5 text-[13px] leading-snug text-ink-soft">
            <MapPin className="mt-[2px] h-3.5 w-3.5 shrink-0 text-ink-mute" strokeWidth={2.4} />
            <span className="min-w-0">{parking.address}</span>
          </p>
        </div>

        <button
          type="button"
          data-testid="detail-close"
          onClick={onClose}
          aria-label="상세 닫기"
          className="tap tap-target-44 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-ink/[0.06] text-ink-soft transition-colors hover:bg-ink/[0.12] hover:text-ink"
        >
          <X className="h-4 w-4" strokeWidth={2.6} />
        </button>
      </div>

      {/* 핵심 결론 — 선택한 시간에 얼마인지 */}
      <div className="mx-5 mt-4 rounded-2xl bg-ink/[0.04] p-4 dark:bg-white/[0.04]">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11.5px] font-bold uppercase tracking-wider text-ink-mute">선택한 시간 예상 요금</p>
            <p
              data-testid="detail-cost"
              className={cn(
                'tnum mt-1 text-[30px] font-extrabold leading-none tracking-[-0.03em]',
                evaluation.cost === 0 && !closed ? 'text-free-600 dark:text-free-400' : 'text-ink',
              )}
            >
              {costLabel}
            </p>
          </div>
          <p className="shrink-0 text-right text-[12px] font-semibold text-ink-soft">
            {formatDurationShort(evaluation.totalMinutes)} 주차
            {evaluation.freeMinutes > 0 && (
              <span className="mt-0.5 block text-free-600 dark:text-free-400">
                무료 {formatDurationShort(evaluation.freeMinutes)}
              </span>
            )}
          </p>
        </div>

        {evaluation.status === 'unknown' && parking.tel && (
          <a
            data-testid="detail-call"
            href={'tel:' + parking.tel}
            className="mt-3 flex items-center justify-center gap-1.5 rounded-xl bg-brand-500 py-2.5 text-[13px] font-bold text-white shadow-[0_8px_20px_-8px_rgba(50,139,255,0.9)] transition-transform active:scale-95"
          >
            <Phone className="h-4 w-4" strokeWidth={2.6} />
            {parking.tel} 로 요금 문의
          </a>
        )}

        {perks.length > 0 && (
          /*
           * 조건부 혜택은 요금 계산에 넣지 않는다 — 아무것도 사지 않은 사람에게
           * 공짜라고 말하게 되기 때문이다. 대신 조건을 그대로 옮겨 보여 준다.
           */
          <div data-testid="detail-perks" className="mt-3 rounded-xl bg-brand-500/[0.07] px-3 py-2.5">
            <p className="flex items-center gap-1.5 text-[12px] font-bold text-brand-700 dark:text-brand-300">
              <Tag className="h-3.5 w-3.5" strokeWidth={2.6} />
              조건·대상에 따라 무료
            </p>
            <ul className="mt-1.5 space-y-1">
              {perks.map((p) => (
                <li key={p} className="text-[12.5px] leading-snug text-ink-soft">
                  {p}
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-[11px] leading-snug text-ink-mute">
              위 예상 요금에는 이 혜택이 반영되어 있지 않습니다.
            </p>
          </div>
        )}

        {evaluation.reasons.length > 0 && (
          <ul data-testid="detail-reasons" className="mt-3 space-y-1.5 border-t border-hairline/70 pt-3">
            {evaluation.reasons.map((reason) => (
              <li key={reason} className="flex items-start gap-1.5 text-[12.5px] leading-snug text-ink-soft">
                <Info className="mt-[2px] h-3.5 w-3.5 shrink-0 text-ink-mute" strokeWidth={2.4} />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 1-Tap 길안내 */}
      <div className="px-5 pt-4">
        <p className="mb-2 text-[11.5px] font-bold uppercase tracking-wider text-ink-mute">길안내</p>
        <NaviButtons target={{ name: parking.name, lat: parking.lat, lng: parking.lng }} />
      </div>

      <div className="space-y-3 px-5 pb-5 pt-4">
        <InfoRow
          icon={<CalendarClock className="h-4 w-4" strokeWidth={2.4} />}
          label="운영시간"
          value={
            <span className="tnum grid gap-0.5">
              {(['weekday', 'saturday', 'holiday'] as const).map((k) => (
                <span key={k} className="flex gap-2">
                  <span className="w-10 shrink-0 text-ink-mute">{DAY_TYPE_LABEL[k]}</span>
                  <span className={cn(evaluation.dayType === k && 'font-bold text-ink')}>
                    {k === 'holiday' ? holidayLabel(parking) : rangeLabel(parking.hours[k])}
                  </span>
                </span>
              ))}
            </span>
          }
        />

        <InfoRow
          icon={<Receipt className="h-4 w-4" strokeWidth={2.4} />}
          label="요금 체계"
          value={<span className="tnum">{describeFee(parking)}</span>}
        />

        <InfoRow
          icon={<CircleParking className="h-4 w-4" strokeWidth={2.4} />}
          label="규모 · 거리"
          value={
            <span className="tnum">
              {parking.capacity > 0 ? parking.capacity + '면' : '규모 미상'} · {formatDistance(distanceKm)}
              {parking.managedBy ? ' · ' + parking.managedBy : ''}
            </span>
          }
        />

        {parking.payment && (
          <InfoRow
            icon={<Wallet className="h-4 w-4" strokeWidth={2.4} />}
            label="결제수단"
            value={parking.payment}
          />
        )}

        {parking.tel && (
          <InfoRow
            icon={<Phone className="h-4 w-4" strokeWidth={2.4} />}
            label="전화"
            value={
              <a href={'tel:' + parking.tel} className="tnum font-semibold text-brand-600 dark:text-brand-300">
                {parking.tel}
              </a>
            }
          />
        )}

        {parking.note && (
          <InfoRow
            icon={<Info className="h-4 w-4" strokeWidth={2.4} />}
            label="특기사항"
            value={<span className="leading-relaxed">{parking.note}</span>}
          />
        )}

        {isSample ? (
          <p className="flex items-start gap-1.5 rounded-lg bg-conditional-500/10 px-2.5 py-2 text-[11.5px] leading-snug text-conditional-700 dark:text-conditional-300">
            <TriangleAlert className="mt-[1px] h-3.5 w-3.5 shrink-0" strokeWidth={2.4} />
            <span>
              <b>예시 데이터입니다.</b> 요금·운영시간은 기능 시연용으로 가공한 값이며 실제와 다릅니다.
              공공데이터포털 인증키를 연결하면 실제 데이터로 바뀝니다.
            </span>
          </p>
        ) : parking.sourceUrl ? (
          /*
           * 표준데이터에 없어 보완표에서 채운 주차장.
           * 공공누리 출처 표시는 행정안전부 표준데이터에만 해당하므로 여기에 붙이면 안 된다.
           * 어디서 확인했는지를 링크로 그대로 밝혀 사용자가 직접 대조할 수 있게 한다.
           */
          <p className="pt-1 text-[11px] leading-relaxed text-ink-mute">
            표준데이터에 없어 관리기관 공식 안내에서 직접 확인했습니다{parking.sourceVerifiedOn ? ' (' + parking.sourceVerifiedOn + ' 확인)' : ''}.{' '}
            <a
              href={parking.sourceUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="font-semibold text-brand-600 underline underline-offset-2 dark:text-brand-300"
            >
              출처 보기
            </a>
          </p>
        ) : (
          <p className="pt-1 text-[11px] leading-relaxed text-ink-mute">
            {parking.updatedAt ? '데이터 기준일 ' + parking.updatedAt + ' · ' : ''}
            출처: 행정안전부 전국주차장정보표준데이터 (공공누리 제1유형)
          </p>
        )}
      </div>
    </motion.section>
  )
}

function InfoRow({ icon, label, value }: { icon: React.ReactNode; label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-[1px] flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink/[0.05] text-ink-mute">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[11.5px] font-bold text-ink-mute">{label}</p>
        <div className="mt-0.5 text-[13px] font-medium text-ink-soft">{value}</div>
      </div>
    </div>
  )
}
