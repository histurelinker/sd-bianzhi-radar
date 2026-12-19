import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  List,
} from 'lucide-react';
import { CalendarEventItem } from '@shared/types';

interface Props {
  onOpenAnnouncement: (id: string) => void;
}

const EVENT_COLORS: Record<CalendarEventItem['eventType'], string> = {
  reg_end: 'bg-rose-50 text-rose-800 border-rose-200',
  pay_end: 'bg-amber-50 text-amber-800 border-amber-200',
  admit_card: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  written_exam: 'bg-blue-50 text-blue-800 border-blue-200',
  interview: 'bg-purple-50 text-purple-800 border-purple-200',
};

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function formatYm(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export const CalendarView: React.FC<Props> = ({ onOpenAnnouncement }) => {
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [viewMode, setViewMode] = useState<'month' | 'list'>('month');
  const [cursorDate, setCursorDate] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  useEffect(() => {
    void window.radarApi.getCalendarEvents().then(setEvents);
  }, []);

  const conflictDays = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of events) {
      if (ev.hasConflict) {
        const arr = map.get(ev.dateYmd) || [];
        arr.push(ev);
        map.set(ev.dateYmd, arr);
      }
    }
    return [...map.entries()];
  }, [events]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of events) {
      const arr = map.get(ev.dateYmd) || [];
      arr.push(ev);
      map.set(ev.dateYmd, arr);
    }
    return map;
  }, [events]);

  const calendarCells = useMemo(() => {
    const y = cursorDate.getFullYear();
    const m = cursorDate.getMonth();
    const first = new Date(y, m, 1);
    const startOffset = (first.getDay() + 6) % 7; // 周一=0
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

  const todayYmd = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`;

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-5">
      {/* 顶部横幅 */}
      <div className="rounded-2xl bg-gradient-to-r from-indigo-600 to-blue-600 text-white p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            <CalendarDays className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold">报考日程日历</h1>
            <p className="text-xs text-indigo-100 mt-0.5">
              自动汇总你收藏与报考中的报名截止、缴费、打准考证与笔面试时间；若多场考试撞在同一天，会自动标红提醒！
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-xl bg-white/15 p-1 text-xs font-bold">
          <button
            type="button"
            onClick={() => setViewMode('month')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer ${
              viewMode === 'month' ? 'bg-white text-indigo-700 shadow-xs' : 'text-white hover:bg-white/10'
            }`}
          >
            <CalendarDays className="w-3.5 h-3.5" />
            月历视图
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer ${
              viewMode === 'list' ? 'bg-white text-indigo-700 shadow-xs' : 'text-white hover:bg-white/10'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            时间轴 ({events.length})
          </button>
        </div>
      </div>

      {/* 笔试/面试同日撞期红警 */}
      {conflictDays.length > 0 && (
        <div className="rounded-2xl bg-rose-50 border border-rose-300 p-4 space-y-2 text-xs">
          <div className="font-extrabold text-rose-800 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            发现 {conflictDays.length} 天存在笔试/面试撞期，请提前取舍！
          </div>
          {conflictDays.map(([ymd, list]) => (
            <div key={ymd} className="text-rose-900">
              <strong className="mr-2">{ymd}：</strong>
              {list.map((e, i) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => onOpenAnnouncement(e.announcementId)}
                  className="underline hover:text-rose-700 mr-2 cursor-pointer"
                >
                  [{e.label}] {e.title.slice(0, 24)}
                  {i < list.length - 1 ? ' / ' : ''}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      {events.length === 0 ? (
        <div className="rounded-2xl bg-white border border-dashed border-slate-300 p-12 text-center space-y-2">
          <Clock className="w-8 h-8 text-slate-300 mx-auto" />
          <div className="text-sm font-bold text-slate-700">当前日历还没有待办考务节点</div>
          <p className="text-xs text-slate-500">
            去「在报看板」收藏几篇想报的公告，或在详情页补充缴费/笔试时间，这里会自动排好整月日程并在电脑右下角按时提醒你。
          </p>
        </div>
      ) : viewMode === 'month' ? (
        <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-xs">
          <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between bg-slate-50">
            <button
              type="button"
              onClick={() => setCursorDate(new Date(cursorDate.getFullYear(), cursorDate.getMonth() - 1, 1))}
              className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-700 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="text-sm font-extrabold text-slate-900">
              {cursorDate.getFullYear()} 年 {cursorDate.getMonth() + 1} 月
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCursorDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}
                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                回本月
              </button>
              <button
                type="button"
                onClick={() => setCursorDate(new Date(cursorDate.getFullYear(), cursorDate.getMonth() + 1, 1))}
                className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-700 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 bg-slate-50 border-b border-slate-200 text-center text-xs font-bold text-slate-500 py-2">
            {WEEKDAYS.map((w) => (
              <div key={w}>周{w}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 divide-x divide-y divide-slate-100">
            {calendarCells.map((cell, idx) => {
              const dayEvents = cell.ymd ? byDay.get(cell.ymd) || [] : [];
              const isToday = cell.ymd === todayYmd;
              return (
                <div
                  key={idx}
                  className={`min-h-[104px] p-1.5 text-[11px] ${
                    cell.ymd ? 'bg-white' : 'bg-slate-50/50'
                  }`}
                >
                  {cell.day !== null && (
                    <div className="flex items-center justify-between mb-1">
                      <span
                        className={`w-6 h-6 rounded-full flex items-center justify-center font-bold ${
                          isToday ? 'bg-blue-600 text-white' : 'text-slate-700'
                        }`}
                      >
                        {cell.day}
                      </span>
                      {dayEvents.some((e) => e.hasConflict) && (
                        <span className="text-[10px] font-bold text-rose-600">撞期!</span>
                      )}
                    </div>
                  )}
                  <div className="space-y-1">
                    {dayEvents.slice(0, 3).map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => onOpenAnnouncement(ev.announcementId)}
                        className={`w-full text-left px-1.5 py-0.5 rounded border text-[10px] leading-tight truncate cursor-pointer ${
                          ev.hasConflict
                            ? 'bg-rose-100 border-rose-400 text-rose-900 font-bold'
                            : EVENT_COLORS[ev.eventType]
                        }`}
                        title={`${ev.label} · ${ev.dateTime} · ${ev.title}`}
                      >
                        {ev.label}·{ev.city}
                      </button>
                    ))}
                    {dayEvents.length > 3 && (
                      <div className="text-[10px] text-slate-400 pl-1">+{dayEvents.length - 3} 项</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {events.map((ev) => (
            <button
              key={ev.id}
              type="button"
              onClick={() => onOpenAnnouncement(ev.announcementId)}
              className={`w-full text-left rounded-2xl bg-white border p-4 flex flex-wrap items-center justify-between gap-3 hover:border-blue-300 transition cursor-pointer ${
                ev.hasConflict ? 'border-rose-300 bg-rose-50/40' : 'border-slate-200'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className={`px-2.5 py-1 rounded-lg border text-xs font-bold shrink-0 ${EVENT_COLORS[ev.eventType]}`}>
                  {ev.label}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">{ev.title}</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {ev.city} {ev.isManual ? '· 手动维护' : '· 自动识别'}
                    {ev.hasConflict ? ' · ⚠ 当日多场考试撞期' : ''}
                  </div>
                </div>
              </div>
              <div className="text-sm font-extrabold font-mono text-slate-800 shrink-0">
                {ev.dateTime}
              </div>
            </button>
          ))}
        </div>
      )}
      <div className="text-[11px] text-slate-400 text-right">
        当前月份：{formatYm(cursorDate)} ｜ 共汇总 {events.length} 个考务日程节点
      </div>
    </div>
  );
};
