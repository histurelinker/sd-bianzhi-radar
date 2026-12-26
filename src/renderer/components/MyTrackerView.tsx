import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ClipboardList,
  Copy,
  ExternalLink,
  Star,
  Trash2,
} from 'lucide-react';
import {
  Announcement,
  ApplicationStage,
  ApplicationTrackerRecord,
  SavedPositionRecord,
} from '@shared/types';
import { parseLocalDateTimeMs } from '@shared/constants';
import { STAGE_TONE } from '../design/semantic';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/PageHeader';
import { SegmentedControl } from './ui/SegmentedControl';
import { SelectMenu } from './ui/SelectMenu';
import { SemanticBadge } from './ui/SemanticBadge';

interface Props {
  refreshNonce: number;
  nowMs?: number;
  onOpenAnnouncement: (id: string) => void;
  onJumpToBoard: () => void;
  onDataChanged: () => void;
}

const STAGE_GROUPS: Array<{ title: string; stages: ApplicationStage[] }> = [
  { title: '进行中（待缴费 / 待初审 / 备考 / 进面）', stages: ['wait_payment', 'applied_review', 'paid_exam', 'written_done', 'interview'] },
  { title: '备料拟报与重点关注', stages: ['preparing', 'watching'] },
  { title: '已结束 / 已放弃', stages: ['rejected', 'dropped'] },
];

const ALL_STAGE_OPTIONS: Array<{ value: string; label: string }> = [
  ...(Object.keys(STAGE_TONE) as ApplicationStage[]).map((k) => ({
    value: k,
    label: STAGE_TONE[k].label,
  })),
  { value: '__clear__', label: '移除报考进度' },
];

function formatTrackerCountdown(regEndAt: string | null | undefined, nowMs: number): { text: string; urgent: boolean } | null {
  if (!regEndAt) return null;
  const endMs = parseLocalDateTimeMs(regEndAt);
  if (endMs === null) return null;
  const diff = endMs - nowMs;
  if (diff <= 0) return { text: '已截止', urgent: false };
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 1) return { text: `剩 ${Math.max(1, Math.floor(diff / 60_000))} 分`, urgent: true };
  if (hours < 48) return { text: `剩 ${hours} 小时`, urgent: true };
  const days = Math.ceil(diff / (24 * 3_600_000));
  return { text: `剩 ${days} 天`, urgent: days <= 3 };
}

export const MyTrackerView: React.FC<Props> = ({
  refreshNonce,
  nowMs,
  onOpenAnnouncement,
  onJumpToBoard,
  onDataChanged,
}) => {
  const effectiveNowMs = nowMs ?? Date.now();
  const [subTab, setSubTab] = useState<'trackers' | 'positions'>('trackers');
  const [stageFilter, setStageFilter] = useState<'all' | 'wait_payment' | 'active' | 'plan'>('all');
  const [trackers, setTrackers] = useState<ApplicationTrackerRecord[]>([]);
  const [annMap, setAnnMap] = useState<Map<string, Announcement>>(new Map());
  const [savedPositions, setSavedPositions] = useState<SavedPositionRecord[]>([]);
  const [posNotes, setPosNotes] = useState<Record<string, string>>({});
  const [noteSavedId, setNoteSavedId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const dirtyNoteIdsRef = useRef<Set<string>>(new Set());
  const posNotesRef = useRef<Record<string, string>>(posNotes);
  posNotesRef.current = posNotes;
  const reqSeqRef = useRef(0);

  const loadAll = async () => {
    const seq = ++reqSeqRef.current;
    try {
      const [trList, spList, savedAnns] = await Promise.all([
        window.radarApi.listTrackers(),
        window.radarApi.listSavedPositions(),
        window.radarApi.queryAnnouncements({ tab: 'saved', lightweight: true }),
      ]);
      if (seq !== reqSeqRef.current) return;
      setTrackers(trList);
      setSavedPositions(spList);
      setPosNotes((prev) => {
        const next: Record<string, string> = {};
        for (const sp of spList) {
          // 仅保留用户正在编辑的未落盘草稿，非脏项始终以服务端最新值（如备份恢复）为准
          next[sp.id] = dirtyNoteIdsRef.current.has(sp.id) && sp.id in prev ? prev[sp.id] : sp.note || '';
        }
        return next;
      });
      const map = new Map<string, Announcement>();
      for (const a of savedAnns) map.set(a.id, a);
      setAnnMap(map);
      setErrorMsg('');
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      setErrorMsg(`加载报考列表失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [refreshNonce]);

  const kpi = useMemo(() => {
    let waitPay = 0;
    let active = 0;
    let plan = 0;
    for (const t of trackers) {
      if (t.stage === 'wait_payment') waitPay++;
      if (['wait_payment', 'applied_review', 'paid_exam', 'written_done', 'interview'].includes(t.stage)) active++;
      if (['preparing', 'watching'].includes(t.stage)) plan++;
    }
    return { waitPay, active, plan, savedPos: savedPositions.length };
  }, [trackers, savedPositions]);

  const handleChangeStage = async (annId: string, nextVal: string) => {
    const nextStage: ApplicationStage | null = nextVal === '__clear__' ? null : (nextVal as ApplicationStage);
    try {
      await window.radarApi.upsertTracker(annId, { stage: nextStage }, 'main');
      onDataChanged();
      setErrorMsg('');
    } catch (e) {
      setErrorMsg(`更新报考进度失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleRemoveSavedPos = async (sp: SavedPositionRecord) => {
    try {
      await window.radarApi.toggleSavedPosition(sp.announcementId, sp.snapshot, '', 'main');
      dirtyNoteIdsRef.current.delete(sp.id);
      setPosNotes((prev) => {
        const next = { ...prev };
        delete next[sp.id];
        return next;
      });
      onDataChanged();
      setErrorMsg('');
    } catch (e) {
      setErrorMsg(`取消岗位星标失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleUpdatePosNote = async (spId: string, note: string, serverNote: string) => {
    if (!dirtyNoteIdsRef.current.has(spId) && note === serverNote) return;
    if (note === serverNote) {
      dirtyNoteIdsRef.current.delete(spId);
      return;
    }
    try {
      await window.radarApi.updateSavedPositionNote(spId, note, 'main');
      if (posNotesRef.current[spId] === note) {
        dirtyNoteIdsRef.current.delete(spId);
      }
      setSavedPositions((prev) => prev.map((x) => (x.id === spId ? { ...x, note } : x)));
      setNoteSavedId(spId);
      setTimeout(() => setNoteSavedId((cur) => (cur === spId ? null : cur)), 1500);
      setErrorMsg('');
    } catch (e) {
      setErrorMsg(`保存岗位备忘失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const copySavedPos = (sp: SavedPositionRecord) => {
    const text = [
      `【${sp.announcementCity || '山东'}】${sp.announcementTitle || ''}`,
      `单位：${sp.unit}`,
      `岗位：${sp.postName}${sp.positionCode ? `（${sp.positionCode}）` : ''}${sp.headcount ? ` · 招 ${sp.headcount} 人` : ''}`,
      `学历：${sp.education || '-'} ｜ 专业：${sp.major || '-'}`,
      sp.announcementRegEndAt ? `报名截止：${sp.announcementRegEndAt}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(sp.id);
    setTimeout(() => setCopiedId((cur) => (cur === sp.id ? null : cur)), 1600);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F8F9FB] overflow-hidden">
      <PageHeader
        title="我的报考总管"
        subtitle="集中追踪所有关注、已报名、待缴费、备考中的公告以及星标细分岗位，不错过任何缴费与笔试节点。"
        actions={
          <SegmentedControl
            value={subTab}
            onChange={setSubTab}
            options={[
              { value: 'trackers', label: '公告进度', count: trackers.length },
              { value: 'positions', label: '星标细分岗位', count: savedPositions.length },
            ]}
          />
        }
      />

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-5xl mx-auto p-6 space-y-5">
          {errorMsg && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-2.5 text-[12.5px] text-rose-800">
              {errorMsg}
            </div>
          )}
          {/* 4 格可交互 KPI 筛选条 */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => {
                setStageFilter((cur) => (subTab === 'trackers' && cur === 'wait_payment' ? 'all' : 'wait_payment'));
                setSubTab('trackers');
              }}
              className={`text-left rounded-xl bg-white border px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all cursor-pointer ${
                subTab === 'trackers' && stageFilter === 'wait_payment'
                  ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/15'
                  : 'border-slate-200/85 hover:border-[#1D4ED8]/40'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-[12px] text-[#5B677A]">
                <span>初审通过待缴费</span>
                {subTab === 'trackers' && stageFilter === 'wait_payment' && (
                  <span className="text-[10.5px] text-[#1D4ED8] font-medium">已筛选</span>
                )}
              </div>
              <div className={`text-[22px] font-semibold mt-1 tabular-nums ${kpi.waitPay > 0 ? 'text-orange-700' : 'text-[#0F172A]'}`}>
                {kpi.waitPay}
              </div>
            </button>
            <button
              type="button"
              onClick={() => {
                setStageFilter((cur) => (subTab === 'trackers' && cur === 'active' ? 'all' : 'active'));
                setSubTab('trackers');
              }}
              className={`text-left rounded-xl bg-white border px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all cursor-pointer ${
                subTab === 'trackers' && stageFilter === 'active'
                  ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/15'
                  : 'border-slate-200/85 hover:border-[#1D4ED8]/40'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-[12px] text-[#5B677A]">
                <span>正在推进 / 备考</span>
                {subTab === 'trackers' && stageFilter === 'active' && (
                  <span className="text-[10.5px] text-[#1D4ED8] font-medium">已筛选</span>
                )}
              </div>
              <div className="text-[22px] font-semibold text-[#1D4ED8] mt-1 tabular-nums">{kpi.active}</div>
            </button>
            <button
              type="button"
              onClick={() => {
                setStageFilter((cur) => (subTab === 'trackers' && cur === 'plan' ? 'all' : 'plan'));
                setSubTab('trackers');
              }}
              className={`text-left rounded-xl bg-white border px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all cursor-pointer ${
                subTab === 'trackers' && stageFilter === 'plan'
                  ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/15'
                  : 'border-slate-200/85 hover:border-[#1D4ED8]/40'
              }`}
            >
              <div className="flex items-center justify-between gap-1 text-[12px] text-[#5B677A]">
                <span>备料拟报 / 关注</span>
                {subTab === 'trackers' && stageFilter === 'plan' && (
                  <span className="text-[10.5px] text-[#1D4ED8] font-medium">已筛选</span>
                )}
              </div>
              <div className="text-[22px] font-semibold text-[#0F172A] mt-1 tabular-nums">{kpi.plan}</div>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('positions')}
              className={`text-left rounded-xl bg-white border px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all cursor-pointer ${
                subTab === 'positions'
                  ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/15'
                  : 'border-slate-200/85 hover:border-[#1D4ED8]/40'
              }`}
            >
              <div className="text-[12px] text-[#5B677A]">已星标细分岗位</div>
              <div className="text-[22px] font-semibold text-amber-700 mt-1 tabular-nums">{kpi.savedPos}</div>
            </button>
          </div>

          {subTab === 'trackers' ? (
            trackers.length === 0 ? (
              <EmptyState
                icon={<ClipboardList className="w-6 h-6" />}
                title="还没有标记报考进度的公告"
                description="在「在报看板」查看任意公告，右上角点击收藏或在详情页选择「备料拟报 / 待初审 / 待缴费 / 备考」，就会自动汇总到这里并同步至考务日历。"
                primaryAction={{
                  label: '去在报看板挑岗位',
                  onClick: onJumpToBoard,
                  trailingIcon: <ArrowRight className="w-3.5 h-3.5" />,
                }}
              />
            ) : (
              <div className="space-y-5">
                {(() => {
                  const visibleTrackers = trackers.filter((t) => {
                    if (stageFilter === 'wait_payment') return t.stage === 'wait_payment';
                    if (stageFilter === 'active') {
                      return ['wait_payment', 'applied_review', 'paid_exam', 'written_done', 'interview'].includes(t.stage);
                    }
                    if (stageFilter === 'plan') return ['preparing', 'watching'].includes(t.stage);
                    return true;
                  });
                  if (visibleTrackers.length === 0) {
                    return (
                      <div className="rounded-xl bg-white border border-slate-200/85 p-8 text-center space-y-2">
                        <div className="text-[13px] text-[#5B677A]">当前筛选阶段暂无公告记录</div>
                        <button
                          type="button"
                          onClick={() => setStageFilter('all')}
                          className="h-7 px-3 rounded-lg bg-[#EEF3FF] text-[#1D4ED8] text-[12px] font-medium cursor-pointer"
                        >
                          查看全部进度 ({trackers.length})
                        </button>
                      </div>
                    );
                  }
                  return STAGE_GROUPS.map((grp) => {
                    const items = visibleTrackers.filter((t) => grp.stages.includes(t.stage));
                    if (items.length === 0) return null;
                    return (
                      <section key={grp.title} className="space-y-2">
                        <h2 className="text-[12.5px] font-semibold text-[#475569] px-1 tabular-nums">
                          {grp.title} · {items.length}
                        </h2>
                        <div className="rounded-xl bg-white border border-slate-200/85 divide-y divide-slate-200/70 shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-visible">
                          {items.map((tr) => {
                            const ann = annMap.get(tr.announcementId);
                            const stageTone = STAGE_TONE[tr.stage];
                            const cd = formatTrackerCountdown(ann?.regEndAt, effectiveNowMs);
                            return (
                              <div
                                key={tr.announcementId}
                                className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#FAFBFD] transition-colors"
                              >
                                <div
                                  className="min-w-0 flex-1 cursor-pointer"
                                  onClick={() => onOpenAnnouncement(tr.announcementId)}
                                >
                                  <div className="flex flex-wrap items-center gap-2 text-[12px]">
                                    <SemanticBadge tone={stageTone} />
                                    {ann && (
                                      <span className="text-[#475569] font-medium">
                                        {ann.city}
                                        {ann.county ? `·${ann.county}` : ''}
                                      </span>
                                    )}
                                    {cd && (
                                      <span
                                        className={`px-1.5 py-[1px] rounded text-[11px] font-semibold tabular-nums ${
                                          cd.urgent
                                            ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                            : 'bg-slate-100 text-[#475569]'
                                        }`}
                                      >
                                        {cd.text}
                                      </span>
                                    )}
                                    {ann?.regEndAt && (
                                      <span className="text-rose-700 font-medium tabular-nums">
                                        报名截止 {ann.regEndAt}
                                      </span>
                                    )}
                                    {(() => {
                                      const ov = new Set(tr.manualSchedule?.manualOverrides || []);
                                      const writtenAt =
                                        tr.manualSchedule?.writtenExamAt ||
                                        (!ov.has('writtenExamAt') ? ann?.examSchedule?.writtenExamAt : null);
                                      return writtenAt ? (
                                        <span className="text-[#1D4ED8] font-medium tabular-nums">
                                          笔试 {writtenAt}
                                        </span>
                                      ) : null;
                                    })()}
                                  </div>
                                  <div className="text-[14px] font-semibold text-[#0F172A] mt-1.5 hover:text-[#1D4ED8] transition-colors">
                                    {ann?.title || `公告 ${tr.announcementId}`}
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  <SelectMenu
                                    size="xs"
                                    value={tr.stage}
                                    onChange={(v) => void handleChangeStage(tr.announcementId, v)}
                                    options={ALL_STAGE_OPTIONS}
                                    className="w-40"
                                    align="right"
                                  />
                                  {ann?.url && (
                                    <button
                                      type="button"
                                      onClick={() => void window.radarApi.openExternal(ann.url)}
                                      className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#475569] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                                      title="打开官方原文"
                                    >
                                      <ExternalLink className="w-3.5 h-3.5" />
                                      原文
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => onOpenAnnouncement(tr.announcementId)}
                                    className="h-7 px-3 rounded-lg border border-slate-200 bg-white hover:bg-[#EEF3FF] hover:border-blue-200 hover:text-[#1D4ED8] text-[#334155] text-[12px] font-medium cursor-pointer transition-colors"
                                  >
                                    查看详情
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  });
                })()}
              </div>
            )
          ) : savedPositions.length === 0 ? (
            <EmptyState
              icon={<Star className="w-6 h-6 text-amber-500" />}
              title="还没有星标具体细分岗位"
              description="打开任意公告的岗位明细表，点击行首的 ★ 星标，就能把心仪的具体岗位（如“历下区财务岗 01”）单独收集到这里对比备注。"
              primaryAction={{
                label: '去在报看板挑岗位',
                onClick: onJumpToBoard,
                trailingIcon: <ArrowRight className="w-3.5 h-3.5" />,
              }}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {savedPositions.map((sp) => (
                <div
                  key={sp.id}
                  className="rounded-xl bg-white border border-slate-200/85 p-4 flex flex-col justify-between gap-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                >
                  <div className="space-y-2.5">
                    {sp.staleWarning && (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[12px] text-amber-900 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                        官方曾重新发布岗位表，此岗位信息可能已变动，建议核对原文。
                      </div>
                    )}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[14px] font-semibold text-[#0F172A] flex items-center gap-2 flex-wrap">
                          <span>{sp.postName}</span>
                          {sp.headcount ? (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[11.5px] font-medium tabular-nums">
                              招 {sp.headcount} 人
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[12px] text-[#5B677A] mt-0.5">
                          {sp.unit}
                          {sp.positionCode ? ` · 代码 ${sp.positionCode}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => copySavedPos(sp)}
                          className="p-1.5 rounded-lg text-[#5B677A] hover:text-[#1D4ED8] hover:bg-[#EEF3FF] cursor-pointer"
                          title="复制发微信"
                        >
                          {copiedId === sp.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemoveSavedPos(sp)}
                          className="p-1.5 rounded-lg text-[#5B677A] hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="取消星标"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="text-[12px] text-[#334155] bg-[#F8F9FB] border border-slate-200/70 rounded-lg p-3 space-y-1">
                      <div>
                        <span className="text-[#5B677A]">专业要求：</span>
                        {sp.major || '详见原表'}
                      </div>
                      <div>
                        <span className="text-[#5B677A]">学历条件：</span>
                        {sp.education || '详见原表'}
                      </div>
                      {sp.announcementRegEndAt && (
                        <div className="text-rose-700 font-medium tabular-nums">
                          报名截止：{sp.announcementRegEndAt}
                        </div>
                      )}
                    </div>

                    <div className="relative">
                      <input
                        value={posNotes[sp.id] ?? sp.note ?? ''}
                        onChange={(e) => {
                          dirtyNoteIdsRef.current.add(sp.id);
                          setPosNotes((prev) => ({ ...prev, [sp.id]: e.target.value }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.currentTarget.blur();
                          }
                        }}
                        onBlur={(e) => void handleUpdatePosNote(sp.id, e.target.value, sp.note || '')}
                        placeholder="给这个岗位写句备忘（回车或失焦自动保存）..."
                        className="w-full h-8 rounded-lg border border-slate-200/90 bg-white px-2.5 pr-14 text-[12px] text-[#0F172A] placeholder:text-[#5B677A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                      {noteSavedId === sp.id && (
                        <span className="absolute right-2.5 top-2 text-[11px] text-emerald-700 font-medium">
                          已保存
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onOpenAnnouncement(sp.announcementId)}
                    className="w-full h-8 rounded-lg bg-[#F3F5F8] hover:bg-[#EEF3FF] text-[#334155] hover:text-[#1D4ED8] text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span className="truncate max-w-[260px]">
                      所属公告：{sp.announcementTitle || '打开详情'}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
