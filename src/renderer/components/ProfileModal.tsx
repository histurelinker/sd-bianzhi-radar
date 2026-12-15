import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, UserCheck, X } from 'lucide-react';
import { CandidateProfile } from '@shared/types';
import { ProfileFormBody } from './ProfileFormBody';

interface Props {
  open: boolean;
  isFirstTime?: boolean;
  profile: CandidateProfile;
  onSkipOrClose: () => void;
  onSave: (next: CandidateProfile) => Promise<void>;
}

/**
 * 首次进入软件的个人报考条件引导弹窗（填写或跳过后不再反复打扰，后续统一在顶部「我的」页面维护）
 */
export const ProfileModal: React.FC<Props> = ({
  open,
  isFirstTime = true,
  profile,
  onSkipOrClose,
  onSave,
}) => {
  const [openSeq, setOpenSeq] = useState(0);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setOpenSeq((n) => n + 1);
    }
    wasOpenRef.current = open;
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col max-h-[90vh] overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-gradient-to-r from-emerald-50/90 to-blue-50/80">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                {isFirstTime ? '欢迎使用齐鲁编制雷达 · 先填一下你的条件' : '填写我的报考条件'}
                <Sparkles className="w-4 h-4 text-emerald-600" />
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                花 30 秒填好学历、职称、专业和年龄，点进官网前就能直接看出合不合格；以后随时在顶部<strong>「我的」</strong>里修改。
              </p>
            </div>
          </div>
          <button
            onClick={onSkipOrClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-white/80 hover:text-slate-700 cursor-pointer"
            title="先跳过，稍后去「我的」里填"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          <ProfileFormBody
            profile={profile}
            initToken={openSeq}
            submitLabel="保存并立刻开始筛岗位"
            showPauseAndReset={false}
            secondaryAction={{
              label: '先跳过，稍后去「我的」填',
              onClick: onSkipOrClose,
            }}
            onSave={async (next) => {
              await onSave(next);
            }}
          />
        </div>
      </div>
    </div>
  );
};
