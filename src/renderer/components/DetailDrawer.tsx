import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Building2,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Link2,
  MapPin,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { Announcement } from '@shared/types';
import { CATEGORY_META, LAYER_LABELS, STATUS_META } from '@shared/shandong-regions';

interface Props {
  item: Announcement | null;
  onClose: () => void;
  onUpdateState: (
    id: string,
    patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string }
  ) => void;
  onOpenExternal: (url: string) => void;
}

export function formatCountdownText(item: Announcement): string {
  if (item.status === 'rolling') return '长期有效 / 招满即止';
  if (item.status === 'needs_verify') return '截止时间待点原文核对';
  if (item.status === 'expired') return '报名已截止';

  const now = Date.now();
  if (item.status === 'upcoming' && item.regStartAt) {
    const startMs = new Date(item.regStartAt.replace(' ', 'T') + ':00').getTime();
    const days = Math.max(1, Math.ceil((startMs - now) / 86400000));
    return `${days} 天后开始报名`;
  }
  if (item.regEndAt) {
    const endMs = new Date(item.regEndAt.replace(' ', 'T') + ':00').getTime();
    const diff = endMs - now;
    if (diff <= 0) return '报名已截止';
    const hours = Math.floor(diff / 3600000);
    if (hours < 48) {
      return `紧急！仅剩 ${Math.max(1, hours)} 小时截止`;
    }
    const days = Math.ceil(diff / 86400000);
    return `距报名截止还剩 ${days} 天`;
  }
  return '正在报名中';
}

export const DetailDrawer: React.FC<Props> = ({ item, onClose, onUpdateState, onOpenExternal }) => {
  const [note, setNote] = useState('');

  useEffect(() => {
    setNote(item?.userNote || '');
  }, [item?.id, item?.userNote]);

  if (!item) return null;

  const stMeta = STATUS_META[item.status] || STATUS_META.open;

  return (
    <aside className="w-[440px] shrink-0 border-l border-slate-200 bg-white flex flex-col h-full shadow-lg">
      <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="px-2 py-0.5 text-xs font-bold rounded-md border"
              style={{ color: stMeta.color, backgroundColor: stMeta.bg, borderColor: stMeta.border }}
            >
              {formatCountdownText(item)}
            </span>
            {item.isExtended && (
              <span className="px-2 py-0.5 text-xs font-bold rounded-md bg-purple-100 text-purple-800 border border-purple-200">
                已延期报名
              </span>
            )}
            {item.aiEnhanced && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200">
                <Sparkles className="w-3 h-3" />
                AI辅助核对
              </span>
            )}
          </div>
          <h3 className="text-base font-bold text-slate-900 leading-snug">{item.title}</h3>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {/* 主操作大按钮 */}
        <button
          onClick={() => onOpenExternal(item.url)}
          className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-sm transition cursor-pointer"
        >
          <ExternalLink className="w-4 h-4" />
          打开官方原文查看岗位表并报名
        </button>

        {/* 快捷状态切换 */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={() => onUpdateState(item.id, { isBookmarked: !item.isBookmarked })}
            className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              item.isBookmarked
                ? 'bg-amber-50 border-amber-300 text-amber-800'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Bookmark className={`w-4 h-4 ${item.isBookmarked ? 'fill-amber-400 text-amber-500' : ''}`} />
            {item.isBookmarked ? '已收藏关注' : '收藏此岗位'}
          </button>

          <button
            onClick={() => onUpdateState(item.id, { isApplied: !item.isApplied })}
            className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              item.isApplied
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <CheckCircle2 className={`w-4 h-4 ${item.isApplied ? 'text-emerald-600' : ''}`} />
            {item.isApplied ? '已标记为报名' : '标记为已报名'}
          </button>
        </div>

        {/* 关键信息卡 */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="text-slate-500 w-16 shrink-0">所属地区</span>
            <span className="font-semibold text-slate-900">
              {item.city}
              {item.county ? ` · ${item.county}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <Building2 className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="text-slate-500 w-16 shrink-0">招录单位</span>
            <span className="font-medium text-slate-900">{item.organization}</span>
          </div>
          {item.headcount && (
            <div className="flex items-center gap-2 text-slate-700">
              <Users className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="text-slate-500 w-16 shrink-0">招录人数</span>
              <span className="font-bold text-blue-700">约 {item.headcount} 人</span>
            </div>
          )}
          <div className="flex items-start gap-2 text-slate-700">
            <CalendarClock className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <span className="text-slate-500 w-16 shrink-0">报名时段</span>
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">
                {item.regStartAt || '见原文'} 至 {item.regEndAt || (item.status === 'rolling' ? '长期/招满即止' : '请核对原文')}
              </div>
              <div className="text-[11px] text-slate-500 leading-relaxed">
                原文摘录：{item.regRawText}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 text-slate-700 pt-1 border-t border-slate-200/80">
            <Link2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="text-slate-500 w-16 shrink-0">抓取来源</span>
            <span className="text-slate-700">
              [{LAYER_LABELS[item.sourceLayer] || item.sourceLayer}] {item.sourceName}（发文：{item.publishDate}）
            </span>
          </div>
        </div>

        {/* 编制标签及大白话解释 */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-slate-700">编制 / 用工性质识别</div>
          <div className="space-y-1.5">
            {item.categories.map((cat) => {
              const meta = CATEGORY_META[cat];
              if (!meta) return null;
              return (
                <div
                  key={cat}
                  className="rounded-lg px-3 py-2 text-xs border"
                  style={{ backgroundColor: meta.bg, borderColor: `${meta.color}33` }}
                >
                  <div className="font-bold" style={{ color: meta.color }}>
                    {meta.label}
                  </div>
                  <div className="text-slate-600 mt-0.5">{meta.desc}</div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 补充 / 延期公告联动 */}
        {item.supplements && item.supplements.length > 0 && (
          <div className="rounded-xl border border-purple-200 bg-purple-50/70 p-3.5 space-y-2">
            <div className="text-xs font-bold text-purple-900 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-purple-600" />
              关联的补充 / 延期 / 核减公告
            </div>
            {item.supplements.map((sup, i) => (
              <button
                key={i}
                onClick={() => onOpenExternal(sup.url)}
                className="w-full text-left p-2 rounded-lg bg-white hover:bg-purple-100/50 border border-purple-200/80 text-xs transition cursor-pointer"
              >
                <div className="font-medium text-purple-900">{sup.title}</div>
                <div className="text-[11px] text-purple-700 mt-0.5">
                  发文：{sup.publishDate || '近期'}
                  {sup.detectedNewDeadline ? ` ｜ 自动更新截止至：${sup.detectedNewDeadline}` : ''}
                </div>
              </button>
            ))}
          </div>
        )}

        {/* 其他转载来源 */}
        {item.altSources && item.altSources.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-bold text-slate-700">同公告其他来源（已自动去重归并）</div>
            <div className="flex flex-wrap gap-1.5">
              {item.altSources.map((alt, i) => (
                <button
                  key={i}
                  onClick={() => onOpenExternal(alt.url)}
                  className="px-2.5 py-1 rounded-lg text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
                >
                  {alt.name} ↗
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 个人备忘录 */}
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-slate-700 block">
            我的备忘笔记（自动保存在本机）
          </label>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => onUpdateState(item.id, { userNote: note })}
            rows={3}
            placeholder="比如：岗位表第3行计算机专业符合、需提前准备学信网认证、截止前一天提醒孩子报名..."
            className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
          />
        </div>
      </div>
    </aside>
  );
};
