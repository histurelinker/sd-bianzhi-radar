import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Plus, Search, Trash2 } from 'lucide-react';
import { SessionMode, UiPreferences, WechatCheckItem } from '@shared/types';
import { formatDateYmd } from '@shared/constants';
import { ALL_CITIES } from '@shared/shandong-regions';
import { PageHeader } from './ui/PageHeader';
import { SelectMenu } from './ui/SelectMenu';
import { Switch } from './ui/Switch';

interface Props {
  items: WechatCheckItem[];
  favoriteCities: string[];
  uiPrefs?: UiPreferences;
  sessionMode?: SessionMode;
  onSaveUiPrefs: (patch: Partial<UiPreferences>) => void;
  onTrialBlocked?: (msg: string) => void;
}

export const WechatPanel: React.FC<Props> = ({
  items,
  favoriteCities,
  uiPrefs,
  sessionMode = 'main',
  onSaveUiPrefs,
  onTrialBlocked,
}) => {
  const [city, setCity] = useState('');
  const [kw, setKw] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [addingOpen, setAddingOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCity, setNewCity] = useState(favoriteCities[0] || '济南');
  const [newFocus, setNewFocus] = useState('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const checkedMap = uiPrefs?.wechatChecked || {};
  const customItems = uiPrefs?.customWechatItems || [];
  const allItems = [...customItems, ...items];
  const favSet = new Set(favoriteCities);

  const filtered = allItems.filter((w) => {
    if (city && w.city !== city) return false;
    if (kw.trim()) {
      const q = kw.trim().toLowerCase();
      return (
        w.accountName.toLowerCase().includes(q) ||
        w.focus.toLowerCase().includes(q) ||
        w.city.toLowerCase().includes(q) ||
        (w.tip || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const af = favSet.has(a.city) ? 0 : 1;
    const bf = favSet.has(b.city) ? 0 : 1;
    return af - bf;
  });

  const handleCopy = (item: WechatCheckItem) => {
    navigator.clipboard.writeText(item.accountName).catch(() => {});
    setCopiedId(item.id);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedId(null), 1800);
    if (sessionMode === 'trial') {
      onTrialBlocked?.('已复制公众号名（当前在亲友试算模式，不改动本人查漏记录）');
      return;
    }
    const today = formatDateYmd(new Date());
    onSaveUiPrefs({
      wechatChecked: {
        ...checkedMap,
        [item.id]: { followed: checkedMap[item.id]?.followed ?? true, lastCheckedAt: today },
      },
    });
  };

  const setFollowed = (id: string, nextVal: boolean) => {
    if (sessionMode === 'trial') {
      onTrialBlocked?.('亲友试算模式下不修改本人公众号关注记录，点左下角切回「本人档案」即可修改');
      return;
    }
    const cur = checkedMap[id];
    onSaveUiPrefs({
      wechatChecked: {
        ...checkedMap,
        [id]: {
          followed: nextVal,
          lastCheckedAt: cur?.lastCheckedAt || formatDateYmd(new Date()),
        },
      },
    });
  };

  const handleAddCustom = () => {
    if (sessionMode === 'trial') {
      onTrialBlocked?.('亲友试算模式下不可修改本人自定义公众号列表，请先切回「本人档案」');
      return;
    }
    if (!newName.trim()) return;
    const nextItem: WechatCheckItem = {
      id: `custom-wx-${Date.now()}`,
      city: newCity,
      accountName: newName.trim(),
      focus: newFocus.trim() || '自定义关注的地方招聘公众号',
      category: '自添公众号',
      isCustom: true,
    };
    onSaveUiPrefs({ customWechatItems: [nextItem, ...customItems] });
    setNewName('');
    setNewFocus('');
    setAddingOpen(false);
  };

  const removeCustom = (id: string) => {
    if (sessionMode === 'trial') {
      onTrialBlocked?.('亲友试算模式下不可删除本人自定义公众号，请先切回「本人档案」');
      return;
    }
    onSaveUiPrefs({ customWechatItems: customItems.filter((c) => c.id !== id) });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F8F9FB] overflow-hidden">
      <PageHeader
        title="全山东高频招聘公众号查漏"
        subtitle="政府官网已全量自动抓取；少数仅发微信的地方小国企、医院临聘或街道岗，点复制去微信搜一搜并标记查漏日期即可零死角。"
        actions={
          <div className="flex items-center gap-2">
            <div className="relative w-52">
              <Search className="w-3.5 h-3.5 text-[#5B677A] absolute left-3 top-2.5 pointer-events-none" />
              <input
                value={kw}
                onChange={(e) => setKw(e.target.value)}
                placeholder="搜城市或公众号名..."
                className="w-full h-8 pl-8 pr-3 rounded-lg border border-slate-200/90 bg-[#F8F9FB] focus:bg-white focus:border-[#1D4ED8] text-[12.5px] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setAddingOpen((v) => !v)}
              className="h-8 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              自添公众号
            </button>
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto p-6 space-y-5">
          {addingOpen && (
            <div className="rounded-xl bg-white border border-blue-200/90 p-4 flex flex-wrap items-end gap-3 text-[12.5px] shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="w-32">
                <label className="block text-[#5B677A] text-[12px] mb-1">归属地市</label>
                <SelectMenu
                  size="sm"
                  value={newCity}
                  onChange={setNewCity}
                  options={ALL_CITIES.map((c) => ({ value: c, label: c }))}
                  className="w-full"
                />
              </div>
              <div className="flex-1 min-w-[180px]">
                <label className="block text-[#5B677A] text-[12px] mb-1">公众号名称</label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="例如：XX区人社微发布"
                  className="w-full h-8 rounded-lg border border-slate-200 px-3 text-[12.5px] focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[#5B677A] text-[12px] mb-1">主要发布内容（可选）</label>
                <input
                  value={newFocus}
                  onChange={(e) => setNewFocus(e.target.value)}
                  placeholder="例如：本地城投、社区社工招聘"
                  className="w-full h-8 rounded-lg border border-slate-200 px-3 text-[12.5px] focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <button
                type="button"
                onClick={handleAddCustom}
                className="h-8 px-4 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium cursor-pointer"
              >
                添加保存
              </button>
            </div>
          )}

          {/* 省直 + 16 地市筛选条 */}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setCity('')}
              className={`h-7 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer tabular-nums ${
                city === ''
                  ? 'bg-[#1D4ED8] text-white'
                  : 'bg-white border border-slate-200/90 text-[#334155] hover:bg-[#F3F5F8]'
              }`}
            >
              全部地区 ({allItems.length})
            </button>
            {ALL_CITIES.map((c) => {
              const isFav = favSet.has(c);
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCity(city === c ? '' : c)}
                  className={`h-7 px-2.5 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                    city === c
                      ? 'bg-[#1D4ED8] text-white'
                      : isFav
                      ? 'bg-[#EEF3FF] border border-blue-200/90 text-[#1D4ED8] hover:bg-blue-100/70'
                      : 'bg-white border border-slate-200/90 text-[#334155] hover:bg-[#F3F5F8]'
                  }`}
                >
                  {isFav ? '★ ' : ''}
                  {c}
                </button>
              );
            })}
          </div>

          {sorted.length === 0 ? (
            <div className="rounded-xl bg-white border border-slate-200/85 p-10 text-center text-[12.5px] text-[#5B677A]">
              没有找到匹配的公众号，试试清空搜索词或点击右上角「自添公众号」。
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {sorted.map((item) => {
                const st = checkedMap[item.id];
                const followed = Boolean(st?.followed);
                return (
                  <div
                    key={item.id}
                    className={`rounded-xl bg-white border p-4 flex flex-col justify-between gap-3.5 transition-all shadow-[0_1px_2px_rgba(15,23,42,0.03)] ${
                      followed
                        ? 'border-emerald-300/80'
                        : 'border-slate-200/85 hover:border-slate-300'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-[#EEF3FF] text-[#1D4ED8] font-semibold text-[12px] flex items-center justify-center shrink-0">
                            {item.city.slice(0, 2)}
                          </div>
                          <div className="min-w-0">
                            <div className="text-[13.5px] font-semibold text-[#0F172A] truncate">
                              {item.accountName}
                            </div>
                            <div className="text-[11.5px] text-[#5B677A] truncate">
                              {item.city} · {item.category}
                            </div>
                          </div>
                        </div>
                        {item.isCustom && (
                          <button
                            type="button"
                            onClick={() => removeCustom(item.id)}
                            className="p-1 text-[#5B677A] hover:text-rose-600 cursor-pointer shrink-0"
                            title="删除自定义项"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <p className="text-[12.5px] text-[#475569] mt-2.5 leading-relaxed">{item.focus}</p>
                      {item.tip && (
                        <p className="text-[11.5px] text-amber-900 bg-amber-50 border border-amber-200/70 rounded-lg px-2.5 py-1.5 mt-2">
                          提示：{item.tip}
                        </p>
                      )}
                    </div>

                    <div className="space-y-2.5 pt-2 border-t border-slate-100">
                      <div className="flex items-center justify-between text-[11.5px] text-[#5B677A]">
                        <div className="flex items-center gap-2">
                          <Switch
                            size="sm"
                            checked={followed}
                            onChange={(v) => setFollowed(item.id, v)}
                            ariaLabel={`标记已关注 ${item.accountName}`}
                          />
                          <span className={followed ? 'text-emerald-700 font-medium' : 'text-[#5B677A]'}>
                            {followed ? '已在微信关注' : '未关注'}
                          </span>
                        </div>
                        {st?.lastCheckedAt && (
                          <span className="tabular-nums">上次查漏 {st.lastCheckedAt}</span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleCopy(item)}
                        className={`w-full h-8 px-3 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                          copiedId === item.id
                            ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                            : 'bg-[#F3F5F8] hover:bg-[#EEF3FF] text-[#334155] hover:text-[#1D4ED8]'
                        }`}
                      >
                        {copiedId === item.id ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            已复制，去微信搜一搜即可
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            复制公众号名
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
