import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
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
import { APPLICATION_STAGE_META } from '@shared/constants';

interface Props {
  onOpenAnnouncement: (id: string) => void;
  onDataChanged: () => void;
}

const STAGE_GROUPS: Array<{ title: string; stages: ApplicationStage[]; accent: string }> = [
  { title: '进行中（待缴费 / 已报名 / 备考）', stages: ['wait_payment', 'applied_review', 'paid_exam', 'written_done', 'interview'], accent: 'text-blue-700' },
  { title: '备料拟报 & 重点关注', stages: ['preparing', 'watching'], accent: 'text-emerald-700' },
  { title: '已结束 / 已放弃', stages: ['rejected', 'dropped'], accent: 'text-slate-500' },
];

export const MyTrackerView: React.FC<Props> = ({ onOpenAnnouncement, onDataChanged }) => {
  const [subTab, setSubTab] = useState<'trackers' | 'positions'>('trackers');
  const [trackers, setTrackers] = useState<ApplicationTrackerRecord[]>([]);
  const [annMap, setAnnMap] = useState<Map<string, Announcement>>(new Map());
  const [savedPositions, setSavedPositions] = useState<SavedPositionRecord[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadAll = async () => {
    const [trList, spList, savedAnns] = await Promise.all([
      window.radarApi.listTrackers(),
      window.radarApi.listSavedPositions(),
      window.radarApi.queryAnnouncements({ tab: 'all', lightweight: true }),
    ]);
    setTrackers(trList);
    setSavedPositions(spList);
    const map = new Map<string, Announcement>();
    for (const a of savedAnns) map.set(a.id, a);
    setAnnMap(map);
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleChangeStage = async (annId: string, nextStage: ApplicationStage | null) => {
    await window.radarApi.upsertTracker(annId, { stage: nextStage }, 'main');
    await loadAll();
    onDataChanged();
  };

  const handleRemoveSavedPos = async (sp: SavedPositionRecord) => {
    await window.radarApi.toggleSavedPosition(sp.announcementId, sp.snapshot, '', 'main');
    await loadAll();
    onDataChanged();
  };

  const handleUpdatePosNote = async (spId: string, note: string) => {
    await window.radarApi.updateSavedPositionNote(spId, note, 'main');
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
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-5">
      <div className="rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            <ClipboardList className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold">我的报考总管</h1>
            <p className="text-xs text-blue-100 mt-0.5">
              把所有关注、已报名、待缴费、备考的公告以及星标的具体岗位集中管理，不再用纸笔记漏截止日。
            </p>
          </div>
        </div>
        <div className="inline-flex rounded-xl bg-white/15 p-1 text-xs font-bold">
          <button
            type="button"
            onClick={() => setSubTab('trackers')}
            className={`px-3.5 py-1.5 rounded-lg transition cursor-pointer ${
              subTab === 'trackers' ? 'bg-white text-blue-700 shadow-xs' : 'text-white hover:bg-white/10'
            }`}
          >
            公告进度 ({trackers.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('positions')}
            className={`px-3.5 py-1.5 rounded-lg transition cursor-pointer ${
              subTab === 'positions' ? 'bg-white text-blue-700 shadow-xs' : 'text-white hover:bg-white/10'
            }`}
          >
            星标细分岗位 ({savedPositions.length})
          </button>
        </div>
      </div>

      {subTab === 'trackers' ? (
        trackers.length === 0 ? (
          <div className="rounded-2xl bg-white border border-dashed border-slate-300 p-12 text-center space-y-2">
            <div className="text-sm font-bold text-slate-700">还没有标记报考进度的公告</div>
            <p className="text-xs text-slate-500">
              在「在报看板」中点开任意公告，选择「关注中 / 备料拟报 / 已报名待初审 / 待缴费 / 备考」即可出现在这里。
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {STAGE_GROUPS.map((grp) => {
              const items = trackers.filter((t) => grp.stages.includes(t.stage));
              if (items.length === 0) return null;
              return (
                <section key={grp.title} className="space-y-2.5">
                  <h2 className={`text-xs font-extrabold ${grp.accent}`}>
                    {grp.title}（{items.length}）
                  </h2>
                  <div className="space-y-2">
                    {items.map((tr) => {
                      const ann = annMap.get(tr.announcementId);
                      const stageMeta = APPLICATION_STAGE_META[tr.stage];
                      return (
                        <div
                          key={tr.announcementId}
                          className="rounded-2xl bg-white border border-slate-200 hover:border-blue-300 p-4 flex flex-wrap items-center justify-between gap-3 transition"
                        >
                          <div
                            className="min-w-0 flex-1 cursor-pointer"
                            onClick={() => onOpenAnnouncement(tr.announcementId)}
                          >
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className={`px-2 py-0.5 rounded-md border font-bold ${stageMeta.badgeClass}`}>
                                {stageMeta.label}
                              </span>
                              {ann && (
                                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-semibold">
                                  {ann.city}
                                </span>
                              )}
                              {ann?.regEndAt && (
                                <span className="text-rose-600 font-semibold">报名截止：{ann.regEndAt}</span>
                              )}
                              {tr.manualSchedule?.writtenExamAt && (
                                <span className="text-blue-700 font-semibold">
                                  笔试：{tr.manualSchedule.writtenExamAt}
                                </span>
                              )}
                            </div>
                            <div className="text-sm font-bold text-slate-900 mt-1.5 hover:text-blue-700">
                              {ann?.title || `公告 ${tr.announcementId}`}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <select
                              value={tr.stage}
                              onChange={(e) =>
                                void handleChangeStage(tr.announcementId, e.target.value as ApplicationStage)
                              }
                              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700"
                            >
                              {Object.entries(APPLICATION_STAGE_META).map(([k, m]) => (
                                <option key={k} value={k}>
                                  {m.label}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => onOpenAnnouncement(tr.announcementId)}
                              className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold cursor-pointer"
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
            })}
          </div>
        )
      ) : savedPositions.length === 0 ? (
        <div className="rounded-2xl bg-white border border-dashed border-slate-300 p-12 text-center space-y-2">
          <Star className="w-8 h-8 text-amber-400 mx-auto" />
          <div className="text-sm font-bold text-slate-700">还没有星标具体细分岗位</div>
          <p className="text-xs text-slate-500">
            在公告详情的岗位表里，点击每一行最左侧的 ★ 星标，就能把心仪的具体岗位（如“历下区财务岗 01”）单独收藏对比！
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {savedPositions.map((sp) => (
            <div
              key={sp.id}
              className="rounded-2xl bg-white border border-slate-200 p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-2">
                {sp.staleWarning && (
                  <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-800 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    官方曾重新发布岗位表，此岗位名称/代码可能已变更，建议打开原文核对。
                  </div>
                )}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-extrabold text-slate-900">
                      {sp.postName}
                      {sp.headcount ? (
                        <span className="ml-1.5 text-xs font-semibold text-emerald-700">招 {sp.headcount} 人</span>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-600 mt-0.5">
                      {sp.unit}
                      {sp.positionCode ? ` · 代码 ${sp.positionCode}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => copySavedPos(sp)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 cursor-pointer"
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
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      title="取消星标"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="text-[11px] text-slate-600 bg-slate-50 rounded-xl p-2.5 space-y-1">
                  <div>
                    <strong>专业要求：</strong>
                    {sp.major || '详见原表'}
                  </div>
                  <div>
                    <strong>学历条件：</strong>
                    {sp.education || '详见原表'}
                  </div>
                  {sp.announcementRegEndAt && (
                    <div className="text-rose-600 font-semibold">报名截止：{sp.announcementRegEndAt}</div>
                  )}
                </div>

                <input
                  defaultValue={sp.note}
                  onBlur={(e) => void handleUpdatePosNote(sp.id, e.target.value)}
                  placeholder="给这个岗位写句备忘（失焦自动保存）..."
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 focus:outline-none focus:border-blue-500"
                />
              </div>

              <button
                type="button"
                onClick={() => onOpenAnnouncement(sp.announcementId)}
                className="w-full py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                查看所属公告：{sp.announcementTitle?.slice(0, 26) || '打开详情'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
