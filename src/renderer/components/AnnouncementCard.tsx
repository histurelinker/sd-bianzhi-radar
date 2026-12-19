import React from 'react';
import {
  AlertCircle,
  Bookmark,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileSpreadsheet,
  HelpCircle,
  Image as ImageIcon,
  MapPin,
  Search,
  Sparkles,
  Users,
} from 'lucide-react';
import { Announcement, SessionMode } from '@shared/types';
import { APPLICATION_STAGE_META, ELIGIBILITY_META, parseLocalDateTimeMs } from '@shared/constants';
import { CATEGORY_META, STATUS_META } from '@shared/shandong-regions';

interface Props {
  item: Announcement;
  selected: boolean;
  sessionMode: SessionMode;
  nowMs: number;
  todayYmd: string;
  onSelect: (id: string) => void;
  onToggleBookmark: (id: string, next: boolean) => void;
  onOpenExternal: (url: string) => void;
}

function formatCountdown(regEndAt: string | null, isRolling: boolean | undefined, nowMs: number): {
  text: string;
  urgent: boolean;
} {
  if (regEndAt) {
    const endMs = parseLocalDateTimeMs(regEndAt);
    if (endMs !== null) {
      const diffMs = endMs - nowMs;
      if (diffMs <= 0) return { text: '已截止', urgent: false };
      const hours = Math.floor(diffMs / 3_600_000);
      if (hours < 1) {
        const mins = Math.max(1, Math.floor(diffMs / 60_000));
        return { text: `仅剩 ${mins} 分钟`, urgent: true };
      }
      if (hours < 48) {
        return { text: `剩 ${hours} 小时截止`, urgent: true };
      }
      const days = Math.ceil(diffMs / (24 * 3_600_000));
      return { text: `剩 ${days} 天截止`, urgent: days <= 3 };
    }
  }
  if (isRolling) return { text: '长期有效/招满即止', urgent: false };
  return { text: '时间待核原文', urgent: false };
}

/**
 * 统一单卡组件（消除旧版主列表/已过滤折叠列表双份 JSX 漂移）：
 * - 展示未读蓝点、今日新出、报考进度、60s 实时倒计时
 * - 展示 B07 解耦后的资格徽章（高度匹配 vs 可能符合·需自查 vs 信息未完整）+ 黄色软提醒 + Top 1~2 匹配具体岗位名
 */
export const AnnouncementCard: React.FC<Props> = React.memo(
  ({ item, selected, sessionMode, nowMs, todayYmd, onSelect, onToggleBookmark, onOpenExternal }) => {
    const isTrial = sessionMode === 'trial';
    const isTodayNew = Boolean(item.firstSeenAt && item.firstSeenAt.startsWith(todayYmd));
    const isUnread = !isTrial && !item.isRead && item.status !== 'expired';
    const statusMeta = STATUS_META[item.status] || STATUS_META.open;
    const catMeta = CATEGORY_META[item.primaryCategory] || CATEGORY_META.public_official;
    const countdown = formatCountdown(item.regEndAt, item.isRolling, nowMs);

    const fit = item.listMatchSummary;
    const eligStatus = fit?.eligibilityStatus || 'unset';
    const eligMeta = ELIGIBILITY_META[eligStatus];
    const stageMeta = !isTrial && item.trackerStage ? APPLICATION_STAGE_META[item.trackerStage] : null;
    const hasImages = (item.attachments || []).some((a) => a.ext === 'image');
    const posCount = item.positionCount ?? item.positions?.length ?? 0;

    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(item.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(item.id);
          }
        }}
        className={`group rounded-2xl border p-4 transition cursor-pointer bg-white ${
          selected
            ? 'border-blue-500 ring-2 ring-blue-500/15 shadow-sm'
            : 'border-slate-200/90 hover:border-blue-300 hover:shadow-xs'
        }`}
      >
        {/* 顶行：状态 + 地市 + 编制类别 + 资格结论 + 收藏 */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {isUnread && (
              <span
                className="w-2 h-2 rounded-full bg-blue-600 shrink-0"
                title="未读公告"
              />
            )}
            <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${statusMeta.colorClass}`}>
              {statusMeta.label}
            </span>
            <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold">
              <MapPin className="w-3 h-3 text-slate-500" />
              {item.city}
              {item.county ? `·${item.county}` : ''}
            </span>
            <span className={`px-2 py-0.5 rounded-md text-[11px] font-medium border ${catMeta.colorClass}`}>
              {catMeta.shortLabel}
            </span>
            {isTodayNew && (
              <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                今日新出
              </span>
            )}
            {item.isExtended && (
              <span className="px-1.5 py-0.5 rounded-md bg-orange-50 text-orange-700 border border-orange-200 text-[10px] font-bold">
                延期
              </span>
            )}
            {stageMeta && (
              <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${stageMeta.badgeClass}`}>
                {stageMeta.shortLabel}
              </span>
            )}
            {eligStatus !== 'unset' && eligMeta && (
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold border ${eligMeta.badgeClass}`}
                title={fit?.headline || eligMeta.label}
              >
                {eligStatus === 'confirmed_eligible' && <CheckCircle2 className="w-3 h-3" />}
                {eligStatus === 'likely_eligible_check' && <AlertCircle className="w-3 h-3" />}
                {eligStatus === 'needs_manual_review' && <HelpCircle className="w-3 h-3" />}
                {fit?.headline || eligMeta.badgeText}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => onOpenExternal(item.url)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition cursor-pointer"
              title="打开官网原文"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            {!isTrial && (
              <button
                type="button"
                onClick={() => onToggleBookmark(item.id, !item.isBookmarked)}
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  item.isBookmarked
                    ? 'text-amber-500 bg-amber-50 hover:bg-amber-100'
                    : 'text-slate-400 hover:text-amber-500 hover:bg-slate-100'
                }`}
                title={item.isBookmarked ? '取消收藏' : '收藏公告'}
              >
                <Bookmark className={`w-3.5 h-3.5 ${item.isBookmarked ? 'fill-current' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {/* 标题 */}
        <h3
          className={`mt-2 text-[14px] leading-snug tracking-tight group-hover:text-blue-700 transition ${
            isUnread ? 'font-extrabold text-slate-950' : 'font-bold text-slate-800'
          }`}
        >
          {item.title}
        </h3>

        {/* 匹配到的具体岗位预览（Top 1~2） */}
        {fit?.topMatchedPositions && fit.topMatchedPositions.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {fit.topMatchedPositions.slice(0, 2).map((p, idx) => (
              <span
                key={p.positionKey || idx}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50/90 border border-emerald-200/80 text-[11px] text-emerald-900"
              >
                <Sparkles className="w-3 h-3 text-emerald-600 shrink-0" />
                <span className="font-semibold truncate max-w-[200px]">{p.postName || p.unit}</span>
                {p.headcount ? <span className="text-emerald-700">({p.headcount}人)</span> : null}
              </span>
            ))}
          </div>
        )}

        {/* 软提醒自查条（证书/择业期/边界年龄/视力等，绝不伪装成100%确定符合） */}
        {fit?.softReminders && fit.softReminders.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {fit.softReminders.slice(0, 2).map((rem, idx) => (
              <span
                key={`${rem.code}-${idx}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800"
              >
                <AlertCircle className="w-3 h-3 shrink-0 text-amber-600" />
                {rem.label}
              </span>
            ))}
          </div>
        )}

        {/* 门槛摘要 & 搜索表内命中 */}
        {((item.requirements?.cardBadges && item.requirements.cardBadges.length > 0) ||
          (item.searchHitPositions && item.searchHitPositions > 0)) && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {item.searchHitPositions && item.searchHitPositions > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-semibold">
                <Search className="w-3 h-3" />
                表内命中 {item.searchHitPositions} 个岗位
              </span>
            ) : null}
            {(item.requirements?.cardBadges || []).slice(0, 4).map((b, i) => (
              <span
                key={i}
                className="px-2 py-0.5 rounded-md bg-slate-50 border border-slate-200/80 text-slate-600 text-[11px]"
              >
                {b}
              </span>
            ))}
          </div>
        )}

        {/* 底部元信息：截止倒计时、招录人数、岗位数、来源与发文日 */}
        <div className="mt-2.5 pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`inline-flex items-center gap-1 font-semibold ${
                countdown.urgent
                  ? 'text-rose-600'
                  : item.status === 'expired'
                  ? 'text-slate-400'
                  : 'text-slate-700'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              {countdown.text}
              {item.regEndAt && (
                <span className="font-normal text-slate-400">({item.regEndAt.slice(5, 16)})</span>
              )}
            </span>

            {item.headcount && (
              <span className="inline-flex items-center gap-1 text-slate-600">
                <Users className="w-3.5 h-3.5 text-slate-400" />
                招 {item.headcount} 人
              </span>
            )}

            {posCount > 0 && (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                <FileSpreadsheet className="w-3.5 h-3.5" />
                已拆 {posCount} 岗
              </span>
            )}

            {hasImages && posCount === 0 && (
              <span className="inline-flex items-center gap-1 text-indigo-600 font-medium">
                <ImageIcon className="w-3.5 h-3.5" />
                含招聘长图
              </span>
            )}

            {!isTrial && item.savedPositionCount ? (
              <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                ★ 已星标 {item.savedPositionCount} 岗
              </span>
            ) : null}

            {(item.examSchedule?.writtenExamAt || item.manualSchedule?.writtenExamAt) && (
              <span className="inline-flex items-center gap-1 text-blue-700">
                <CalendarClock className="w-3.5 h-3.5" />
                笔试 {(item.manualSchedule?.writtenExamAt || item.examSchedule?.writtenExamAt || '').slice(5, 16)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-slate-400 shrink-0">
            <span className="truncate max-w-[160px]">{item.sourceName}</span>
            {item.publishDate && <span>{item.publishDate}</span>}
          </div>
        </div>
      </div>
    );
  }
);
