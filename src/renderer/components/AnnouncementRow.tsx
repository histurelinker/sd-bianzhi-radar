import React from 'react';
import {
  AlertCircle,
  Bookmark,
  ExternalLink,
  Search,
} from 'lucide-react';
import { Announcement, SessionMode } from '@shared/types';
import { isTimestampLocalToday, parseLocalDateTimeMs } from '@shared/constants';
import {
  getCategoryTone,
  getEligibilityTone,
  getStageTone,
  getStatusTone,
} from '../design/semantic';
import { SemanticBadge } from './ui/SemanticBadge';

interface Props {
  item: Announcement;
  selected: boolean;
  sessionMode: SessionMode;
  density?: 'standard' | 'compact';
  nowMs: number;
  todayYmd: string;
  onSelect: (id: string) => void;
  onToggleBookmark: (id: string, next: boolean) => void;
  onOpenExternal: (url: string) => void;
}

function formatCompactCountdown(
  regEndAt: string | null,
  isRolling: boolean | undefined,
  nowMs: number,
  publishDate?: string
): { text: string; urgent: boolean } {
  if (regEndAt) {
    const endMs = parseLocalDateTimeMs(regEndAt);
    if (endMs !== null) {
      const diffMs = endMs - nowMs;
      if (diffMs <= 0) return { text: '已截止', urgent: false };
      const hours = Math.floor(diffMs / 3_600_000);
      if (hours < 1) {
        return { text: `剩 ${Math.max(1, Math.floor(diffMs / 60_000))} 分`, urgent: true };
      }
      if (hours < 48) {
        return { text: `剩 ${hours} 小时`, urgent: true };
      }
      const days = Math.ceil(diffMs / (24 * 3_600_000));
      return { text: `剩 ${days} 天`, urgent: days <= 3 };
    }
  }
  if (isRolling) return { text: '长期有效', urgent: false };
  return { text: publishDate ? publishDate.slice(5) : '待核时间', urgent: false };
}

/**
 * 商业级高信息密度公告情报流单行卡（取代旧版 1240px 通栏 + 10 枚彩虹药丸堆叠）：
 * - 三层清晰视觉流：状态/地市/倒计时 -> 2行净标题 -> 1枚核心资格结论 + 最佳岗位亮点
 * - 右侧快捷收藏与原文图标固定占位防跳动（建议二），兼容键盘聚焦操作
 */
export const AnnouncementRow: React.FC<Props> = React.memo(
  ({ item, selected, sessionMode, density = 'standard', nowMs, onSelect, onToggleBookmark, onOpenExternal }) => {
    const isTrial = sessionMode === 'trial';
    const isCompact = density === 'compact';
    const isUnread = !isTrial && !item.isRead && item.status !== 'expired';
    const isReadMuted = !isTrial && item.isRead && !selected;
    const isTodayNew = isTimestampLocalToday(item.firstSeenAt, new Date(nowMs));

    const statusTone = getStatusTone(item.status);
    const catTone = getCategoryTone(item.primaryCategory);
    const countdown = formatCompactCountdown(item.regEndAt, item.isRolling, nowMs, item.publishDate);

    const fit = item.listMatchSummary;
    const eligStatus = fit?.eligibilityStatus || 'unset';
    const eligTone = getEligibilityTone(eligStatus);
    const stageTone = !isTrial ? getStageTone(item.trackerStage) : null;
    const topPos = fit?.topMatchedPositions?.[0];
    const firstSoftReminder = fit?.softReminders?.[0];
    const posCount = item.positionCount ?? item.positions?.length ?? 0;

    return (
      <article
        data-announcement-id={item.id}
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(item.id)}
        className={`group relative border-b border-slate-200/75 transition-colors cursor-pointer ${
          isCompact ? 'px-3.5 py-2' : 'px-4 py-3'
        } ${
          selected ? 'bg-[#EEF3FF]/85' : isReadMuted ? 'bg-[#FAFBFD]/65 hover:bg-[#F7F9FC]' : 'bg-white hover:bg-[#F7F9FC]'
        }`}
      >
        {/* 左侧 3px 竖向状态指示条 */}
        <span
          className={`absolute left-0 top-0 bottom-0 w-[3px] transition-colors ${
            selected
              ? 'bg-[#1D4ED8]'
              : item.status === 'urgent'
              ? 'bg-rose-500/80'
              : 'bg-transparent'
          }`}
        />

        {/* 第 1 行：极简状态元信息 + 右侧等宽倒计时 + 固定宽度快捷动作位 */}
        <div className="flex items-center justify-between gap-2 text-[11.5px]">
          <div className="flex items-center gap-1.5 min-w-0">
            {isUnread && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-[#1D4ED8] shrink-0"
                title="未读公告"
              />
            )}
            <span className={`inline-flex items-center gap-1 font-medium shrink-0 ${statusTone.textClass}`}>
              {!isUnread && <span className={`w-1.5 h-1.5 rounded-full ${statusTone.dotClass}`} />}
              {statusTone.shortLabel || statusTone.label}
            </span>
            <span className="text-slate-300">·</span>
            <span className="text-[#475569] font-medium truncate">
              {item.city}
              {item.county ? `·${item.county}` : ''}
            </span>
            <span className="text-slate-300">·</span>
            <span className="text-[#5B677A] shrink-0">{catTone.shortLabel || catTone.label}</span>
            {isTodayNew && (
              <span className="px-1.5 py-[0.5px] rounded bg-emerald-50 text-emerald-700 text-[10.5px] font-medium shrink-0">
                新
              </span>
            )}
            {item.isExtended && (
              <span className="px-1.5 py-[0.5px] rounded bg-orange-50 text-orange-700 text-[10.5px] font-medium shrink-0">
                延期
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span
              className={`tabular-nums font-medium ${
                countdown.urgent
                  ? 'text-rose-700 font-semibold'
                  : item.status === 'expired'
                  ? 'text-[#5B677A]'
                  : 'text-[#5B677A]'
              }`}
            >
              {countdown.text}
            </span>

            {/* 固定宽度的快捷动作槽（悬停/聚焦/已收藏可见，零跳动） */}
            <div
              className={`flex items-center gap-0.5 ml-0.5 transition-opacity ${
                item.isBookmarked && !isTrial
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              {!isTrial && (
                <button
                  type="button"
                  onClick={() => onToggleBookmark(item.id, !item.isBookmarked)}
                  className={`p-1 rounded-md transition-colors cursor-pointer ${
                    item.isBookmarked
                      ? 'text-amber-500 hover:bg-amber-50'
                      : 'text-[#5B677A] hover:text-amber-500 hover:bg-slate-200/60'
                  }`}
                  title={item.isBookmarked ? '取消收藏' : '收藏公告'}
                  aria-label={item.isBookmarked ? '取消收藏' : '收藏公告'}
                >
                  <Bookmark className={`w-3.5 h-3.5 ${item.isBookmarked ? 'fill-current' : ''}`} />
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenExternal(item.url)}
                className="p-1 rounded-md text-[#5B677A] hover:text-[#1D4ED8] hover:bg-slate-200/60 transition-colors cursor-pointer"
                title="打开官网原文"
                aria-label="打开官网原文"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* 第 2 行：高可读净标题（拉开未读与已读视觉权重，紧凑模式单行省屏） */}
        <h3 className={isCompact ? 'mt-1' : 'mt-1.5'}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(item.id);
            }}
            className={`w-full text-left leading-[1.45] transition-colors cursor-pointer focus-visible:outline-none focus-visible:underline ${
              isCompact ? 'text-[13px] line-clamp-1' : 'text-[13.5px] line-clamp-2'
            } ${
              selected
                ? 'font-semibold text-[#0F172A]'
                : isUnread
                ? 'font-semibold text-[#0F172A] group-hover:text-[#1D4ED8]'
                : isReadMuted
                ? 'font-normal text-[#475569] group-hover:text-[#1D4ED8]'
                : 'font-medium text-[#334155] group-hover:text-[#1D4ED8]'
            }`}
          >
            {item.title}
          </button>
        </h3>

        {/* 第 3 行：唯一强语义决策结论 + 1个核心岗位/元数亮点（严控 flex min-w-0 杜绝字符硬截断与右侧招录数贴撞） */}
        <div className={`${isCompact ? 'mt-1.5' : 'mt-2'} flex items-center justify-between gap-2.5 min-w-0`}>
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
            {eligStatus !== 'unset' && (
              <SemanticBadge
                tone={eligTone}
                text={fit?.headline || eligTone.shortLabel}
                className="shrink-0"
              />
            )}
            {stageTone && (
              <SemanticBadge
                tone={stageTone}
                text={stageTone.shortLabel}
                className="shrink-0"
              />
            )}
            {item.searchHitPositions && item.searchHitPositions > 0 ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-[2px] rounded-md bg-blue-50 text-[#1D4ED8] text-[11px] font-medium shrink-0 tabular-nums">
                <Search className="w-3 h-3" />
                命中 {item.searchHitPositions} 岗
              </span>
            ) : topPos ? (
              <span className="text-[12px] text-[#475569] truncate min-w-0">
                {topPos.postName || topPos.unit}
                {topPos.headcount ? ` (${topPos.headcount}人)` : ''}
              </span>
            ) : firstSoftReminder ? (
              <span
                className="inline-flex items-center gap-1 min-w-0 max-w-full text-[11.5px] text-amber-800"
                title={firstSoftReminder.label}
              >
                <AlertCircle className="w-3 h-3 shrink-0 text-amber-600" />
                <span className="truncate">{firstSoftReminder.label}</span>
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2 text-[11.5px] text-[#5B677A] shrink-0 tabular-nums pl-1">
            {item.headcount ? <span>招{item.headcount}人</span> : null}
            {posCount > 0 ? <span>{posCount}岗</span> : null}
          </div>
        </div>
      </article>
    );
  }
);
