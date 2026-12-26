import React from 'react';
import {
  ArrowRight,
  Bookmark,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  UserCheck,
} from 'lucide-react';
import { CandidateProfile, DashboardStats, GlobalFitStats } from '@shared/types';
import {
  calculateAgeYears,
  EDU_LABEL,
  hasConfiguredProfile,
  TITLE_LABEL,
} from '@shared/matcher';
import { ProfileFormBody } from './ProfileFormBody';
import { PageHeader } from './ui/PageHeader';

interface Props {
  profile: CandidateProfile;
  stats: DashboardStats | null;
  globalFitStats: GlobalFitStats | null;
  initToken: number;
  onSaveProfile: (next: CandidateProfile) => Promise<void>;
  onJumpToBoard: (mode: 'qualified' | 'saved') => void;
  onJumpToTracker: () => void;
  onJumpToCalendar: () => void;
}

/**
 * 商业级「我的报考条件」双栏工作区：
 * - 顶部安静 PageHeader（移除大翠绿渐变横幅）
 * - 左 280px 粘性个人画像摘要 + 全山东实时匹配数据卡
 * - 右侧清晰结构化表单
 */
export const MinePanel: React.FC<Props> = ({
  profile,
  stats,
  globalFitStats,
  initToken,
  onSaveProfile,
  onJumpToBoard,
  onJumpToTracker,
  onJumpToCalendar,
}) => {
  const active = hasConfiguredProfile(profile);
  const age = calculateAgeYears(profile.birthYearMonth);

  const summaryItems: Array<{ label: string; value: string }> = [
    { label: '最高学历', value: profile.education ? EDU_LABEL[profile.education] : '未填写' },
    { label: '个人职称', value: profile.professionalTitle ? TITLE_LABEL[profile.professionalTitle] : '不限' },
    { label: '所学专业', value: profile.majors.length ? profile.majors.join(' / ') : '未填写' },
    { label: '当前年龄', value: age !== null ? `约 ${age} 周岁` : '未填写' },
  ];

  const confirmedCount = globalFitStats?.confirmedCount || 0;
  const likelyCheckCount = globalFitStats?.likelyCheckCount || 0;
  const pendingCount = globalFitStats?.pendingCount || 0;
  const filteredTotal = globalFitStats?.filteredTotalCount || 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F8F9FB] overflow-hidden">
      <PageHeader
        title="我的报考条件"
        subtitle="条件仅保存在本机并自动重算全山东岗位匹配；帮亲友试算请点左下角「本人档案」切换。"
        badge={
          <span
            className={`px-2 py-0.5 rounded-md border text-[11.5px] font-medium ${
              active
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200/90'
                : 'bg-slate-100 text-[#5B677A] border-slate-200'
            }`}
          >
            {active ? '智能筛选已开启' : '未启用筛选'}
          </span>
        }
        actions={
          <button
            type="button"
            onClick={() => onJumpToBoard('qualified')}
            className="h-8 px-3.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span>查看我能报的岗位</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        }
      />

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* 左 4 列：粘性个人画像摘要与全局匹配统计 */}
          <aside className="lg:col-span-4 lg:sticky lg:top-6 space-y-4">
            {/* 画像卡 */}
            <div className="rounded-xl bg-white border border-slate-200/85 p-5 space-y-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="flex items-center gap-3 pb-3.5 border-b border-slate-100">
                <div className="w-10 h-10 rounded-xl bg-[#EEF3FF] text-[#1D4ED8] flex items-center justify-center shrink-0">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold text-[#0F172A]">本人主档案</div>
                  <div className="text-[12px] text-[#5B677A]">数据仅留存本机 · 离线可筛</div>
                </div>
              </div>

              <dl className="space-y-2.5 text-[12.5px]">
                {summaryItems.map((it) => (
                  <div key={it.label} className="flex items-start justify-between gap-3">
                    <dt className="text-[#5B677A] shrink-0">{it.label}</dt>
                    <dd className="text-[#0F172A] font-medium text-right">{it.value}</dd>
                  </div>
                ))}
              </dl>
            </div>

            {/* 全山东实时匹配概览（不受看板地区筛选污染） */}
            <div className="rounded-xl bg-white border border-slate-200/85 p-4 space-y-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="text-[12px] font-semibold text-[#5B677A] px-1">全山东实时概览</div>

              <button
                type="button"
                onClick={() => onJumpToBoard('qualified')}
                className="w-full text-left rounded-lg bg-[#FAFBFD] hover:bg-[#EEF3FF]/60 border border-slate-200/75 px-3.5 py-3 space-y-2 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-[#334155] font-medium flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>当前可重点关注</span>
                  </span>
                  <span className="text-[11px] text-[#5B677A] tabular-nums">
                    {active ? `已滤除 ${filteredTotal} 条不符` : '保存条件后生效'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                  <div className="rounded-md bg-white border border-emerald-200/70 px-2 py-1.5">
                    <div className="text-[11px] text-[#5B677A]">高度匹配</div>
                    <div className="text-[16px] font-semibold text-emerald-700 tabular-nums mt-0.5">
                      {active ? confirmedCount : '-'}
                      {active && <span className="text-[10.5px] font-normal text-[#5B677A] ml-0.5">条</span>}
                    </div>
                  </div>
                  <div className="rounded-md bg-white border border-sky-200/70 px-2 py-1.5">
                    <div className="text-[11px] text-[#5B677A]">需自查</div>
                    <div className="text-[16px] font-semibold text-[#1D4ED8] tabular-nums mt-0.5">
                      {active ? likelyCheckCount : '-'}
                      {active && <span className="text-[10.5px] font-normal text-[#5B677A] ml-0.5">条</span>}
                    </div>
                  </div>
                  <div className="rounded-md bg-white border border-amber-200/70 px-2 py-1.5">
                    <div className="text-[11px] text-[#5B677A]">待核原文</div>
                    <div className="text-[16px] font-semibold text-amber-700 tabular-nums mt-0.5">
                      {active ? pendingCount : '-'}
                      {active && <span className="text-[10.5px] font-normal text-[#5B677A] ml-0.5">条</span>}
                    </div>
                  </div>
                </div>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onJumpToBoard('saved')}
                  className="text-left rounded-lg bg-[#FAFBFD] hover:bg-[#EEF3FF]/60 border border-slate-200/75 p-3 transition-colors cursor-pointer"
                >
                  <div className="text-[11.5px] text-[#5B677A] flex items-center justify-between">
                    <span>我收藏的</span>
                    <Bookmark className="w-3.5 h-3.5 text-amber-500" />
                  </div>
                  <div className="text-[18px] font-semibold text-[#0F172A] mt-1 tabular-nums">
                    {stats?.savedTabCount ?? stats?.bookmarkedCount ?? 0}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={onJumpToTracker}
                  className="text-left rounded-lg bg-[#FAFBFD] hover:bg-[#EEF3FF]/60 border border-slate-200/75 p-3 transition-colors cursor-pointer"
                >
                  <div className="text-[11.5px] text-[#5B677A] flex items-center justify-between">
                    <span>报考 / 星标岗</span>
                    <ClipboardList className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  </div>
                  <div className="text-[13px] font-semibold text-[#0F172A] mt-1.5 tabular-nums flex items-baseline gap-2">
                    <span>
                      {stats?.activeTrackedCount ?? stats?.trackedCount ?? 0}
                      <span className="text-[11px] font-normal text-[#5B677A] ml-0.5">公告</span>
                    </span>
                    <span className="text-[#1D4ED8]">
                      {stats?.savedPositionCount ?? 0}
                      <span className="text-[11px] font-normal text-[#5B677A] ml-0.5">岗</span>
                    </span>
                  </div>
                </button>
              </div>

              <button
                type="button"
                onClick={onJumpToCalendar}
                className="w-full h-8 rounded-lg bg-[#F3F5F8] hover:bg-[#EEF3FF] text-[#334155] hover:text-[#1D4ED8] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <CalendarDays className="w-3.5 h-3.5" />
                查看整月报考日历与撞期预警
              </button>
            </div>
          </aside>

          {/* 右 8 列：结构化个人条件维护表单 */}
          <div className="lg:col-span-8 rounded-xl bg-white border border-slate-200/85 shadow-[0_1px_2px_rgba(15,23,42,0.03)] p-6">
            <div className="pb-4 mb-5 border-b border-slate-100">
              <h2 className="text-[15px] font-semibold text-[#0F172A]">条件详情维护</h2>
              <p className="text-[12px] text-[#5B677A] mt-0.5">
                不填的维度默认不限制；填写后系统会结合教育部专业大类目录与岗位表逐行精准比对。
              </p>
            </div>

            <ProfileFormBody
              profile={profile}
              initToken={initToken}
              submitLabel="保存条件并重筛全库"
              showPauseAndReset={true}
              stickyFooter={true}
              onSave={onSaveProfile}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
