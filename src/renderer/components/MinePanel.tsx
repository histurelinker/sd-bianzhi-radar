import React from 'react';
import {
  ArrowRight,
  Bookmark,
  CheckCircle2,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { CandidateProfile, DashboardStats } from '@shared/types';
import {
  calculateAgeYears,
  EDU_LABEL,
  hasConfiguredProfile,
  TITLE_LABEL,
} from '@shared/matcher';
import { ProfileFormBody } from './ProfileFormBody';

interface Props {
  profile: CandidateProfile;
  stats: DashboardStats | null;
  matchedCount: number;
  maybeCount: number;
  mismatchCount: number;
  initToken: number;
  onSaveProfile: (next: CandidateProfile) => Promise<void>;
  onJumpToBoard: (mode: 'match_only' | 'qualified' | 'saved') => void;
}

export const MinePanel: React.FC<Props> = ({
  profile,
  stats,
  matchedCount,
  maybeCount,
  mismatchCount,
  initToken,
  onSaveProfile,
  onJumpToBoard,
}) => {
  const active = hasConfiguredProfile(profile);
  const age = calculateAgeYears(profile.birthYearMonth);

  const summaryChips: string[] = [];
  if (profile.education) summaryChips.push(EDU_LABEL[profile.education]);
  if (profile.professionalTitle) summaryChips.push(TITLE_LABEL[profile.professionalTitle]);
  if (profile.majors.length) summaryChips.push(profile.majors.join(' / '));
  if (age !== null) summaryChips.push(`${age}周岁`);

  return (
    <div className="max-w-4xl mx-auto px-5 py-6 space-y-5">
      {/* 顶部个人概览卡片 */}
      <div className="rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-12 h-12 rounded-2xl bg-white/15 backdrop-blur-xs flex items-center justify-center shrink-0">
            <UserCheck className="w-6 h-6 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-extrabold tracking-tight flex items-center gap-2">
              我的报考资料
              <span className="px-2 py-0.5 rounded-full bg-white/20 text-[11px] font-semibold">
                {active ? '智能筛选已开启' : '尚未启用筛选'}
              </span>
            </h1>
            <p className="text-xs text-emerald-50/95 mt-1">
              {active && summaryChips.length > 0
                ? `当前画像：${summaryChips.join(' · ')}`
                : '填好学历、职称、专业和年龄后，看板会自动帮你把不符合的岗位挡掉，只在你这台电脑本地保存。'}
            </p>
          </div>
        </div>

        <button
          onClick={() => onJumpToBoard('qualified')}
          className="px-4 py-2 rounded-xl bg-white text-emerald-700 hover:bg-emerald-50 text-xs font-bold flex items-center gap-1.5 shadow-xs transition cursor-pointer shrink-0"
        >
          返回在报岗位看板
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 个人报考进度 3 格快捷卡 */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          onClick={() => onJumpToBoard('match_only')}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-emerald-300 p-4 transition cursor-pointer"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>当前明确可报 / 待核对</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-1">
            {active ? matchedCount : '-'}
            <span className="text-xs font-normal text-slate-400 mx-1">/</span>
            <span className="text-lg font-bold text-amber-600">{active ? maybeCount : '-'}</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {active ? `已自动为你挡掉 ${mismatchCount} 条不符合` : '保存下方资料后立即可见'}
          </div>
        </button>

        <button
          onClick={() => onJumpToBoard('saved')}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-amber-300 p-4 transition cursor-pointer"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>我收藏的岗位</span>
            <Bookmark className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl font-extrabold text-amber-600 mt-1">
            {stats?.bookmarkedCount ?? 0}
            <span className="text-xs font-normal text-slate-400 ml-1">条</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">点此直接查看收藏清单</div>
        </button>

        <button
          onClick={() => onJumpToBoard('saved')}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-blue-300 p-4 transition cursor-pointer"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>已标记报名</span>
            <ShieldCheck className="w-4 h-4 text-blue-600" />
          </div>
          <div className="text-2xl font-extrabold text-blue-700 mt-1">
            {stats?.appliedCount ?? 0}
            <span className="text-xs font-normal text-slate-400 ml-1">条</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">个人数据仅存本机，升级不丢失</div>
        </button>
      </div>

      {/* 内嵌个人条件维护表单 */}
      <div className="rounded-2xl bg-white border border-slate-200 shadow-xs p-6">
        <div className="pb-4 mb-4 border-b border-slate-100">
          <h2 className="text-base font-bold text-slate-900">个人条件维护（随时修改，保存即秒级重筛）</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            不填的项默认不限制；勾选「无职称 / 初级 / 中级 / 副高 / 正高」即可自动过滤高校与医院高职称门槛岗位。
          </p>
        </div>

        <ProfileFormBody
          profile={profile}
          initToken={initToken}
          submitLabel="保存我的资料并重筛岗位"
          showPauseAndReset={true}
          onSave={onSaveProfile}
        />
      </div>
    </div>
  );
};
