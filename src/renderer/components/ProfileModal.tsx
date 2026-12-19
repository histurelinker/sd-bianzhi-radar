import React, { useEffect, useRef, useState } from 'react';
import { MapPin, Sparkles, UserCheck, X } from 'lucide-react';
import { CandidateProfile } from '@shared/types';
import { SHANDONG_REGIONS } from '@shared/shandong-regions';
import { ProfileFormBody } from './ProfileFormBody';

interface Props {
  open: boolean;
  isFirstTime?: boolean;
  profile: CandidateProfile;
  favoriteCities: string[];
  onSkipOrClose: () => void;
  onSave: (next: CandidateProfile, selectedFavCities: string[]) => Promise<void>;
}

/**
 * 首次进入软件的个人条件 + 目标城市引导弹窗（保存后空库自动触发首轮极速抓取）
 */
export const ProfileModal: React.FC<Props> = ({
  open,
  isFirstTime = true,
  profile,
  favoriteCities,
  onSkipOrClose,
  onSave,
}) => {
  const [openSeq, setOpenSeq] = useState(0);
  const [favCities, setFavCities] = useState<string[]>(favoriteCities);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setOpenSeq((n) => n + 1);
      setFavCities(favoriteCities.length ? favoriteCities : ['济南', '青岛']);
    }
    wasOpenRef.current = open;
  }, [open, favoriteCities]);

  if (!open) return null;

  const toggleCity = (c: string) => {
    setFavCities((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onSkipOrClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col max-h-[90vh] overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-gradient-to-r from-emerald-50/90 to-blue-50/80">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                {isFirstTime ? '欢迎使用齐鲁编制雷达 · 30 秒定制你的考编雷达' : '填写我的报考条件'}
                <Sparkles className="w-4 h-4 text-emerald-600" />
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                挑好目标城市并填好学历、专业和年龄，软件只保留在你本机，帮亲友试算时也能一键切换。
              </p>
            </div>
          </div>
          <button
            onClick={onSkipOrClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-white/80 hover:text-slate-700 cursor-pointer"
            title="先跳过，稍后去「我的条件」里填"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {isFirstTime && (
            <section className="rounded-xl bg-blue-50/70 border border-blue-200 p-3.5 space-y-2 text-xs">
              <div className="font-bold text-blue-950 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-blue-600" />
                先挑 1～3 个最想去的山东城市（点刷新时优先 20 秒出结果）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SHANDONG_REGIONS.map((r) => {
                  const active = favCities.includes(r.city);
                  return (
                    <button
                      key={r.city}
                      type="button"
                      onClick={() => toggleCity(r.city)}
                      className={`px-2.5 py-1 rounded-lg border font-medium transition cursor-pointer ${
                        active
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {r.city}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <ProfileFormBody
            profile={profile}
            initToken={openSeq}
            submitLabel="保存并立刻开始筛岗位"
            showPauseAndReset={false}
            secondaryAction={{
              label: '先跳过，稍后再填',
              onClick: onSkipOrClose,
            }}
            onSave={async (next) => {
              await onSave(next, favCities);
            }}
          />
        </div>
      </div>
    </div>
  );
};
