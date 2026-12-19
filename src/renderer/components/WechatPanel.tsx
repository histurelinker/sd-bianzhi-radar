import React, { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, MessageCircle, Plus, Search, Trash2 } from 'lucide-react';
import { UiPreferences, WechatCheckItem } from '@shared/types';
import { ALL_CITIES } from '@shared/shandong-regions';

interface Props {
  items: WechatCheckItem[];
  favoriteCities: string[];
  uiPrefs?: UiPreferences;
  onSaveUiPrefs: (patch: Partial<UiPreferences>) => void;
}

export const WechatPanel: React.FC<Props> = ({
  items,
  favoriteCities,
  uiPrefs,
  onSaveUiPrefs,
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

  // 重点关注城市优先排前面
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
    // 顺手记录最近查漏日期
    const today = new Date().toISOString().slice(0, 10);
    onSaveUiPrefs({
      wechatChecked: {
        ...checkedMap,
        [item.id]: { followed: checkedMap[item.id]?.followed ?? true, lastCheckedAt: today },
      },
    });
  };

  const toggleFollowed = (id: string) => {
    const cur = checkedMap[id];
    onSaveUiPrefs({
      wechatChecked: {
        ...checkedMap,
        [id]: {
          followed: !(cur?.followed),
          lastCheckedAt: cur?.lastCheckedAt || new Date().toISOString().slice(0, 10),
        },
      },
    });
  };

  const handleAddCustom = () => {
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
    onSaveUiPrefs({ customWechatItems: customItems.filter((c) => c.id !== id) });
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5">
      <div className="rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-lg font-bold">
            <MessageCircle className="w-5 h-5" />
            全山东 16 地市高频招聘公众号查漏卡
          </div>
          <p className="text-xs text-emerald-50 leading-relaxed max-w-2xl">
            正式编制招聘均已从政府官网自动抓全；极少数只发微信不挂官网的地方小国企、医院临聘或街道岗位，点「复制名字」去微信搜一搜，顺手勾上“已关注”记录查漏日期即可零死角。
          </p>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-56">
            <Search className="w-4 h-4 text-emerald-700 absolute left-3 top-2.5" />
            <input
              value={kw}
              onChange={(e) => setKw(e.target.value)}
              placeholder="搜城市或公众号名..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-white text-slate-800 text-xs focus:outline-none shadow-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => setAddingOpen((v) => !v)}
            className="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            自添
          </button>
        </div>
      </div>

      {addingOpen && (
        <div className="rounded-2xl bg-white border border-emerald-200 p-4 flex flex-wrap items-end gap-2.5 text-xs">
          <div>
            <label className="block text-slate-500 mb-1">归属地市</label>
            <select
              value={newCity}
              onChange={(e) => setNewCity(e.target.value)}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5"
            >
              {ALL_CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1 min-w-[180px]">
            <label className="block text-slate-500 mb-1">公众号名称</label>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="例如：XX区人社微发布"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
            />
          </div>
          <div className="flex-1 min-w-[200px]">
            <label className="block text-slate-500 mb-1">主要发布什么招聘（可选）</label>
            <input
              value={newFocus}
              onChange={(e) => setNewFocus(e.target.value)}
              placeholder="例如：本地城投、社区社工招聘"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
            />
          </div>
          <button
            type="button"
            onClick={handleAddCustom}
            className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
          >
            添加保存
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button
          onClick={() => setCity('')}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
            city === '' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
          }`}
        >
          全部地区 ({allItems.length})
        </button>
        {ALL_CITIES.map((c) => {
          const isFav = favSet.has(c);
          return (
            <button
              key={c}
              onClick={() => setCity(city === c ? '' : c)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                city === c
                  ? 'bg-emerald-600 text-white'
                  : isFav
                  ? 'bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold hover:bg-emerald-100'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {isFav ? '★ ' : ''}
              {c}
            </button>
          );
        })}
      </div>

      {sorted.length === 0 ? (
        <div className="rounded-2xl bg-white border border-dashed border-slate-300 p-10 text-center text-xs text-slate-500">
          没有找到匹配的公众号，试试清空搜索词或点击右上角「自添」录入本地常用公众号。
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {sorted.map((item) => {
            const st = checkedMap[item.id];
            return (
              <div
                key={item.id}
                className={`rounded-xl bg-white border p-4 flex flex-col justify-between gap-3 transition ${
                  st?.followed
                    ? 'border-emerald-300 bg-emerald-50/20'
                    : 'border-slate-200 hover:border-emerald-300 hover:shadow-sm'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">{item.accountName}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-medium">
                        {item.city} · {item.category}
                      </span>
                      {item.isCustom && (
                        <button
                          type="button"
                          onClick={() => removeCustom(item.id)}
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                          title="删除自定义项"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">{item.focus}</p>
                  {item.tip && (
                    <p className="text-[11px] text-amber-800 bg-amber-50 rounded-lg px-2 py-1 mt-2">
                      💡 {item.tip}
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <button
                      type="button"
                      onClick={() => toggleFollowed(item.id)}
                      className={`inline-flex items-center gap-1 font-semibold cursor-pointer ${
                        st?.followed ? 'text-emerald-700' : 'text-slate-500 hover:text-emerald-700'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {st?.followed ? '已在微信关注' : '标为已关注'}
                    </button>
                    {st?.lastCheckedAt && <span>上次查漏：{st.lastCheckedAt}</span>}
                  </div>
                  <button
                    onClick={() => handleCopy(item)}
                    className={`w-full py-1.5 px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
                      copiedId === item.id
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-700'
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
  );
};
