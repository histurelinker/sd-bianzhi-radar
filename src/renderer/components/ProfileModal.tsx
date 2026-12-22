import React, { useEffect, useRef, useState } from 'react';
import { MapPin, X } from 'lucide-react';
import { CandidateProfile } from '@shared/types';
import { SHANDONG_REGIONS } from '@shared/shandong-regions';
import { ProfileFormBody } from './ProfileFormBody';
import { BrandLogo } from './ui/BrandLogo';

interface Props {
  open: boolean;
  isFirstTime?: boolean;
  profile: CandidateProfile;
  favoriteCities: string[];
  onSkipOrClose: () => void;
  onSave: (next: CandidateProfile, selectedFavCities: string[]) => Promise<void>;
}

/**
 * 首次进入软件的个人条件 + 目标城市引导弹窗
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
      role="dialog"
      aria-modal="true"
      aria-label="定制个人报考条件"
      className="fixed inset-x-0 top-[40px] bottom-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onSkipOrClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-modal border border-slate-200/90 flex flex-col max-h-[88vh] overflow-hidden animate-fade-in">
        <div className="px-6 py-4 border-b border-slate-200/85 bg-[#FAFBFD] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BrandLogo size={34} />
            <div>
              <h2 className="text-[15px] font-semibold text-[#0F172A]">
                {isFirstTime ? '欢迎使用齐鲁编制雷达 · 30 秒定制你的考编雷达' : '填写我的报考条件'}
              </h2>
              <p className="text-[12px] text-[#5B677A] mt-0.5">
                选定目标城市并填入学历专业，数据仅存本机，帮亲友查岗位可随时一键切换试算。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSkipOrClose}
            className="p-1.5 rounded-lg text-[#5B677A] hover:bg-slate-200/70 hover:text-[#0F172A] cursor-pointer"
            title="先跳过，稍后去「我的条件」填写"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {isFirstTime && (
            <section className="rounded-xl bg-[#F8F9FB] border border-slate-200/85 p-4 space-y-2.5 text-[12.5px]">
              <div className="font-semibold text-[#0F172A] flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-[#1D4ED8]" />
                先挑 1～3 个最想去的山东地市（极速刷新优先 20 秒出结果）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SHANDONG_REGIONS.map((r) => {
                  const active = favCities.includes(r.city);
                  return (
                    <button
                      key={r.city}
                      type="button"
                      onClick={() => toggleCity(r.city)}
                      className={`h-7 px-2.5 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8] font-semibold'
                          : 'bg-white border-slate-200 text-[#334155] hover:bg-[#F3F5F8]'
                      }`}
                    >
                      {active ? '✓ ' : ''}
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
