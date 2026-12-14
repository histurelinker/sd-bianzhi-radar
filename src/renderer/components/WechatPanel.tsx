import React, { useState } from 'react';
import { Check, Copy, MessageCircle, Search } from 'lucide-react';
import { WechatCheckItem } from '@shared/types';
import { ALL_CITIES } from '@shared/shandong-regions';

interface Props {
  items: WechatCheckItem[];
}

export const WechatPanel: React.FC<Props> = ({ items }) => {
  const [city, setCity] = useState('');
  const [kw, setKw] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = items.filter((w) => {
    if (city && w.city !== city) return false;
    if (kw.trim()) {
      const q = kw.trim();
      return w.accountName.includes(q) || w.focus.includes(q) || w.city.includes(q);
    }
    return true;
  });

  const handleCopy = (item: WechatCheckItem) => {
    navigator.clipboard.writeText(item.accountName).catch(() => {});
    setCopiedId(item.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5">
      <div className="rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-lg font-bold">
            <MessageCircle className="w-5 h-5" />
            全山东 16 地市高频招聘公众号核查卡
          </div>
          <p className="text-xs text-emerald-50 leading-relaxed max-w-2xl">
            所有正式编制招聘按规定都会在政府官网发布（软件已自动抓全）；极少数只发微信不挂官网的地方小城投、医院临聘岗位，您可以按目标地市点「复制名字」，在手机微信搜一搜花 1 分钟扫一眼即可真正零死角。
          </p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-emerald-700 absolute left-3 top-2.5" />
          <input
            value={kw}
            onChange={(e) => setKw(e.target.value)}
            placeholder="搜城市或公众号名..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-white text-slate-800 text-xs focus:outline-none shadow-sm"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button
          onClick={() => setCity('')}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
            city === '' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
          }`}
        >
          全部地区 ({items.length})
        </button>
        {ALL_CITIES.map((c) => (
          <button
            key={c}
            onClick={() => setCity(c)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              city === c ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            {c}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {filtered.map((item) => (
          <div
            key={item.id}
            className="rounded-xl bg-white border border-slate-200 p-4 flex flex-col justify-between gap-3 hover:border-emerald-300 hover:shadow-sm transition"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-slate-900">{item.accountName}</span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-medium shrink-0">
                  {item.city} · {item.category}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">{item.focus}</p>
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
                  已复制，去微信搜索即可
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  复制公众号名
                </>
              )}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
