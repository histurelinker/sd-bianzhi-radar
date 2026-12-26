import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  List,
} from 'lucide-react';
import { Announcement, CalendarEventItem } from '@shared/types';
import { CALENDAR_EVENT_TONE } from '../design/semantic';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';
import { SegmentedControl } from './ui/SegmentedControl';
import { SemanticBadge } from './ui/SemanticBadge';

interface Props {
  refreshNonce: number;
  todayYmd?: string;
  onOpenAnnouncement: (id: string) => void;
  onJumpToBoard: () => void;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const SHORT_EVENT_PREFIX: Record<CalendarEventItem['eventType'], string> = {
  reg_end: '报名',
  pay_end: '缴费',
  admit_card: '准考',
  written_exam: '笔试',
  interview: '面试',
};

function extractCompactUnit(title: string, city: string): string {
  const cleaned = (title || '')
    .replace(/^202\d年(?:度)?/, '')
    .replace(/[“"『「][^”"』」]{2,14}[”"』」]/g, '')
    .replace(/^关于/, '')
    .replace(/(?:202\d年(?:度)?|下半年|上半年|公开招聘|校园招聘|招聘|选聘|引才|公告|简章).*$/, '')
    .replace(/有限公司|集团有限公司|股份有限责任公司|股份有限公司/g, '')
    .trim();
  if (cleaned.length >= 2) return cleaned.slice(0, 7);
  return city || '考务';
}

/**
 * 商业级双栏考务日历（左 70% 精致月历网格 + 右 30% 当日/近期考务议程面板）：
 * - 点击月历任意日期右侧即刻展示当日完整明细，彻底解决小格子里文字截断看不全的问题
 * - 响应 refreshNonce，在详情抽屉改完笔试/缴费日期关闭后自动刷新并保留当前月份与选中日（P1-04）
 */
export const CalendarView: React.FC<Props> = ({
  refreshNonce,
  todayYmd: todayYmdProp,
  onOpenAnnouncement,
  onJumpToBoard,
}) => {
  const todayYmd = todayYmdProp || toYmd(new Date());
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [savedNotices, setSavedNotices] = useState<Announcement[]>([]);
  const [eventTypeFilter, setEventTypeFilter] = useState<'all' | 'reg_end' | 'pay_end' | 'admit_card' | 'exam'>('all');
  const [showAllUnscheduled, setShowAllUnscheduled] = useState(false);
  const [viewMode, setViewMode] = useState<'month' | 'list'>('month');
  const [selectedYmd, setSelectedYmd] = useState<string>(todayYmd);
  const [cursorDate, setCursorDate] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    void Promise.all([
      window.radarApi.getCalendarEvents(),
      window.radarApi.queryAnnouncements({ tab: 'saved', lightweight: true }),
    ])
      .then(([list, saved]) => {
        if (seq !== reqSeqRef.current) return;
        setEvents(list);
        setSavedNotices(saved);
      })
      .catch(() => {
        // ignore transient read error
      });
  }, [refreshNonce]);

  const filteredEvents = useMemo(() => {
    if (eventTypeFilter === 'all') return events;
    if (eventTypeFilter === 'exam') {
      return events.filter((e) => e.eventType === 'written_exam' || e.eventType === 'interview');
    }
    return events.filter((e) => e.eventType === eventTypeFilter);
  }, [events, eventTypeFilter]);

  const unscheduledNotices = useMemo(() => {
    const scheduledIds = new Set(events.map((e) => e.announcementId));
    return savedNotices.filter(
      (a) =>
        !scheduledIds.has(a.id) &&
        a.trackerStage !== 'dropped' &&
        a.trackerStage !== 'rejected'
    );
  }, [events, savedNotices]);

  const conflictDays = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of filteredEvents) {
      if (ev.hasConflict) {
        const arr = map.get(ev.dateYmd) || [];
        arr.push(ev);
        map.set(ev.dateYmd, arr);
      }
    }
    return [...map.entries()];
  }, [filteredEvents]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of filteredEvents) {
      const arr = map.get(ev.dateYmd) || [];
      arr.push(ev);
      map.set(ev.dateYmd, arr);
    }
    return map;
  }, [filteredEvents]);

  const calendarCells = useMemo(() => {
    const y = cursorDate.getFullYear();
    const m = cursorDate.getMonth();
    const first = new Date(y, m, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const cells: Array<{ ymd: string | null; day: number | null }> = [];
    for (let i = 0; i < startOffset; i++) cells.push({ ymd: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ ymd, day: d });
    }
    while (cells.length % 7 !== 0) cells.push({ ymd: null, day: null });
    return cells;
  }, [cursorDate]);

  const selectedDayEvents = useMemo(() => byDay.get(selectedYmd) || [], [byDay, selectedYmd]);
  const upcomingEvents = useMemo(
    () => filteredEvents.filter((e) => e.dateYmd >= todayYmd).slice(0, 8),
    [filteredEvents, todayYmd]
  );

  const unscheduledCardNode =
    unscheduledNotices.length > 0 ? (
      <div className="rounded-xl bg-amber-50/70 border border-amber-200/85 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[12.5px] font-semibold text-amber-900 tabular-nums">
            待补录考务日期（{unscheduledNotices.length} 篇）
          </div>
          {unscheduledNotices.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAllUnscheduled((v) => !v)}
              className="text-[11.5px] text-[#1D4ED8] hover:underline font-medium cursor-pointer"
            >
              {showAllUnscheduled ? '收起' : `展开全部 ${unscheduledNotices.length} 篇`}
            </button>
          )}
        </div>
        <p className="text-[11.5px] text-amber-800/90 leading-relaxed">
          以下已关注公告尚未识别出明确时间，点击即可快速补录缴费或笔试日期并自动开启托盘提醒：
        </p>
        <div className="space-y-1.5">
          {(showAllUnscheduled ? unscheduledNotices : unscheduledNotices.slice(0, 6)).map((ann) => (
            <button
              key={ann.id}
              type="button"
              onClick={() => onOpenAnnouncement(ann.id)}
              className="w-full text-left rounded-lg bg-white border border-amber-200/80 hover:border-[#1D4ED8]/50 px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[#0F172A] truncate">{ann.title}</div>
                <div className="text-[11px] text-[#5B677A] mt-0.5">{ann.city}</div>
              </div>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EEF3FF] text-[#1D4ED8] text-[11px] font-medium shrink-0">
                <Edit3 className="w-3 h-3" />
                补录
              </span>
            </button>
          ))}
        </div>
      </div>
    ) : null;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F8F9FB] overflow-hidden">
      <PageHeader
        title="报考日程日历"
        subtitle="自动汇总你收藏与报考中的报名截止、缴费、打印准考证及笔面试日期；多场考试撞期时自动标红预警。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {events.length > 0 && (
              <SegmentedControl
                size="xs"
                value={eventTypeFilter}
                onChange={setEventTypeFilter}
                options={[
                  { value: 'all', label: '全部', count: events.length },
                  { value: 'reg_end', label: '报名' },
                  { value: 'pay_end', label: '缴费' },
                  { value: 'admit_card', label: '准考证' },
                  { value: 'exam', label: '笔面试' },
                ]}
              />
            )}
            <SegmentedControl
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: 'month', label: '月历视图', icon: <CalendarDays className="w-3.5 h-3.5" /> },
                { value: 'list', label: '时间轴', count: filteredEvents.length, icon: <List className="w-3.5 h-3.5" /> },
              ]}
            />
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto p-6 space-y-5">
          {/* 同日笔面试撞期预警 */}
          {conflictDays.length > 0 && (
            <div className="rounded-xl bg-rose-50 border border-rose-200/90 p-4 space-y-1.5 text-[12.5px]">
              <div className="font-semibold text-rose-800 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                发现 {conflictDays.length} 天存在笔试/面试撞期，请提前取舍
              </div>
              {conflictDays.map(([ymd, list]) => (
                <div key={ymd} className="text-rose-900 pl-5 tabular-nums">
                  <strong className="font-semibold mr-2">{ymd}：</strong>
                  {list.map((e, i) => (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => onOpenAnnouncement(e.announcementId)}
                      className="underline hover:text-rose-700 mr-1.5 cursor-pointer"
                    >
                      [{e.label}] {e.title.slice(0, 26)}
                      {i < list.length - 1 ? ' / ' : ''}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}

          {events.length === 0 && unscheduledNotices.length === 0 ? (
            <EmptyState
              icon={<Clock className="w-6 h-6" />}
              title="当前日历还没有待办考务节点"
              description="去「在报看板」收藏想报的公告，或在公告详情里补充缴费与笔试日期，这里会自动排好整月日程并在截止前通过托盘提醒。"
              primaryAction={{
                label: '去在报看板挑岗位',
                onClick: onJumpToBoard,
                trailingIcon: <ArrowRight className="w-3.5 h-3.5" />,
              }}
            />
          ) : viewMode === 'month' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* 左 8 列：精致月历网格 */}
              <div className="lg:col-span-8 rounded-xl bg-white border border-slate-200/85 overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                <div className="px-5 py-3 border-b border-slate-200/80 flex items-center justify-between bg-[#FAFBFD]">
                  <button
                    type="button"
                    onClick={() =>
                      setCursorDate(new Date(cursorDate.getFullYear(), cursorDate.getMonth() - 1, 1))
                    }
                    className="p-1.5 rounded-lg hover:bg-slate-200/70 text-[#334155] cursor-pointer"
                    aria-label="上一月"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <div className="text-[14px] font-semibold text-[#0F172A] tabular-nums">
                    {cursorDate.getFullYear()} 年 {cursorDate.getMonth() + 1} 月
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const now = new Date();
                        setCursorDate(new Date(now.getFullYear(), now.getMonth(), 1));
                        setSelectedYmd(todayYmd);
                      }}
                      className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[12px] font-medium text-[#334155] cursor-pointer"
                    >
                      今天
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCursorDate(new Date(cursorDate.getFullYear(), cursorDate.getMonth() + 1, 1))
                      }
                      className="p-1.5 rounded-lg hover:bg-slate-200/70 text-[#334155] cursor-pointer"
                      aria-label="下一月"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-7 bg-[#F8F9FB] border-b border-slate-200/80 text-center text-[11.5px] font-semibold text-[#5B677A] py-2">
                  {WEEKDAYS.map((w) => (
                    <div key={w}>周{w}</div>
                  ))}
                </div>

                <div className="grid grid-cols-7 divide-x divide-y divide-slate-200/70">
                  {calendarCells.map((cell, idx) => {
                    const dayEvents = cell.ymd ? byDay.get(cell.ymd) || [] : [];
                    const isToday = cell.ymd === todayYmd;
                    const isSelected = cell.ymd === selectedYmd;
                    const hasConf = dayEvents.some((e) => e.hasConflict);
                    return (
                      <div
                        key={idx}
                        onClick={() => {
                          if (cell.ymd) setSelectedYmd(cell.ymd);
                        }}
                        className={`min-h-[96px] p-1.5 text-[11.5px] transition-colors ${
                          !cell.ymd
                            ? 'bg-[#FAFBFD]/80'
                            : isSelected
                            ? 'bg-[#EEF3FF]/75 cursor-pointer'
                            : 'bg-white hover:bg-[#F8F9FB] cursor-pointer'
                        }`}
                      >
                        {cell.day !== null && cell.ymd && (
                          <div className="flex items-center justify-between mb-1">
                            <button
                              type="button"
                              aria-label={`${cell.ymd}（${dayEvents.length} 项考务）`}
                              aria-pressed={isSelected}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedYmd(cell.ymd!);
                              }}
                              className={`w-6 h-6 rounded-full flex items-center justify-center text-[12px] font-semibold tabular-nums cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/45 ${
                                isToday
                                  ? 'bg-[#1D4ED8] text-white'
                                  : isSelected
                                  ? 'text-[#1D4ED8]'
                                  : 'text-[#334155]'
                              }`}
                            >
                              {cell.day}
                            </button>
                            {hasConf && (
                              <span className="px-1 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">
                                撞期
                              </span>
                            )}
                          </div>
                        )}
                        <div className="space-y-1">
                          {dayEvents.slice(0, 2).map((ev) => {
                            const tone = CALENDAR_EVENT_TONE[ev.eventType];
                            return (
                              <button
                                key={ev.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (cell.ymd) setSelectedYmd(cell.ymd);
                                  onOpenAnnouncement(ev.announcementId);
                                }}
                                className={`w-full text-left px-1.5 py-[2px] rounded border text-[10.5px] leading-tight truncate cursor-pointer ${
                                  ev.hasConflict
                                    ? 'bg-rose-100 border-rose-300 text-rose-900 font-semibold'
                                    : tone.pillClass
                                }`}
                                title={`${ev.label} · ${ev.dateTime} · ${ev.title}`}
                              >
                                {SHORT_EVENT_PREFIX[ev.eventType]}·{extractCompactUnit(ev.title, ev.city)}
                              </button>
                            );
                          })}
                          {dayEvents.length > 2 && (
                            <div className="text-[10.5px] text-[#5B677A] pl-1 tabular-nums">
                              +{dayEvents.length - 2} 项
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 右 4 列：当日详情 + 近期议程侧栏 */}
              <div className="lg:col-span-4 space-y-4">
                <div className="rounded-xl bg-white border border-slate-200/85 p-4 space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                    <div className="text-[13.5px] font-semibold text-[#0F172A] tabular-nums">
                      {selectedYmd} 日程
                    </div>
                    <span className="text-[11.5px] text-[#5B677A] tabular-nums">
                      {selectedDayEvents.length} 项
                    </span>
                  </div>
                  {selectedDayEvents.length === 0 ? (
                    <div className="py-6 text-center text-[12px] text-[#5B677A]">
                      该日暂无考务安排，点击月历中标有事件的日期查看明细。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {selectedDayEvents.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => onOpenAnnouncement(ev.announcementId)}
                          className="w-full text-left rounded-lg border border-slate-200/80 hover:border-[#1D4ED8]/40 bg-[#FAFBFD] hover:bg-[#EEF3FF]/40 p-3 space-y-1 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <SemanticBadge tone={CALENDAR_EVENT_TONE[ev.eventType]} text={ev.label} />
                            <span className="text-[11.5px] font-mono text-[#5B677A] tabular-nums">
                              {ev.dateTime.slice(11, 16) || '全天'}
                            </span>
                          </div>
                          <div className="text-[12.5px] font-semibold text-[#0F172A] leading-snug">
                            {ev.title}
                          </div>
                          <div className="text-[11.5px] text-[#5B677A]">
                            {ev.city} · {ev.isManual ? '手动维护' : '自动识别'}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl bg-white border border-slate-200/85 p-4 space-y-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="text-[13px] font-semibold text-[#0F172A]">即将到来</div>
                  {upcomingEvents.length === 0 ? (
                    <div className="text-[12px] text-[#5B677A] py-2">暂无待到来的日程</div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {upcomingEvents.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => {
                            setSelectedYmd(ev.dateYmd);
                            const m = ev.dateYmd.match(/^(\d{4})-(\d{2})-/);
                            if (m) {
                              setCursorDate(new Date(Number(m[1]), Number(m[2]) - 1, 1));
                            }
                            onOpenAnnouncement(ev.announcementId);
                          }}
                          className="w-full text-left py-2 hover:text-[#1D4ED8] transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11.5px]">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <span className={`font-medium ${CALENDAR_EVENT_TONE[ev.eventType].textClass}`}>
                                {ev.label} · {ev.city}
                              </span>
                              {ev.hasConflict && (
                                <span className="px-1 py-[0.5px] rounded bg-rose-100 text-rose-700 text-[10px] font-semibold shrink-0">
                                  撞期
                                </span>
                              )}
                            </span>
                            <span className="text-[#5B677A] font-mono tabular-nums shrink-0">{ev.dateYmd}</span>
                          </div>
                          <div className="text-[12.5px] text-[#0F172A] truncate mt-0.5">{ev.title}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {unscheduledCardNode}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {filteredEvents.length === 0 ? (
                <div className="rounded-xl bg-white border border-slate-200/85 p-8 text-center text-[12.5px] text-[#5B677A] space-y-2">
                  <div>
                    {eventTypeFilter !== 'all'
                      ? '当前筛选类型下暂无已排期日程，可切回「全部」查看。'
                      : '已关注的公告尚未录入具体考试日期，可在下方一键补录后自动排入时间轴。'}
                  </div>
                  {eventTypeFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setEventTypeFilter('all')}
                      className="h-7 px-3 rounded-lg bg-[#EEF3FF] text-[#1D4ED8] text-[12px] font-medium cursor-pointer"
                    >
                      显示全部类型 ({events.length})
                    </button>
                  )}
                </div>
              ) : (
                <div className="rounded-xl bg-white border border-slate-200/85 divide-y divide-slate-200/70 shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
                  {filteredEvents.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => onOpenAnnouncement(ev.announcementId)}
                      className={`w-full text-left px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-[#FAFBFD] transition-colors cursor-pointer ${
                        ev.hasConflict ? 'bg-rose-50/45' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <SemanticBadge tone={CALENDAR_EVENT_TONE[ev.eventType]} text={ev.label} />
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-[#0F172A] truncate">{ev.title}</div>
                          <div className="text-[12px] text-[#5B677A] mt-0.5">
                            {ev.city} · {ev.isManual ? '手动维护' : '自动识别'}
                            {ev.hasConflict ? ' · 当日多场考试撞期' : ''}
                          </div>
                        </div>
                      </div>
                      <div className="text-[13px] font-semibold font-mono text-[#0F172A] tabular-nums shrink-0">
                        {ev.dateTime}
                      </div>
                    </button>
                  ))}
                </div>
              )}
              {unscheduledCardNode}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
