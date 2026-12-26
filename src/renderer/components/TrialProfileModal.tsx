import React, { useEffect, useState } from 'react';
import { Plus, Trash2, UserCheck, Users, X } from 'lucide-react';
import { CandidateProfile, TrialProfilePreset } from '@shared/types';
import { DEFAULT_CANDIDATE_PROFILE, EDU_LABEL } from '@shared/matcher';
import { ProfileFormBody } from './ProfileFormBody';

interface Props {
  open: boolean;
  presets: TrialProfilePreset[];
  activeTrialId: string | null;
  onClose: () => void;
  onSelectPreset: (id: string, label?: string) => void;
  onSavePreset: (preset: { id?: string; label: string; profile: CandidateProfile }) => Promise<TrialProfilePreset>;
  onDeletePreset: (id: string) => Promise<void>;
}

/**
 * 亲友临时试算条件管理弹窗（严格与本人收藏/进度/笔记隔离）
 */
export const TrialProfileModal: React.FC<Props> = ({
  open,
  presets,
  activeTrialId,
  onClose,
  onSelectPreset,
  onSavePreset,
  onDeletePreset,
}) => {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [label, setLabel] = useState('');
  const [formSeq, setFormSeq] = useState(0);

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setLabel('');
    }
  }, [open]);

  if (!open) return null;

  const editingPreset =
    editingId && editingId !== 'new' ? presets.find((p) => p.id === editingId) || null : null;

  const startNew = () => {
    setEditingId('new');
    setLabel('');
    setFormSeq((n) => n + 1);
  };

  const startEdit = (p: TrialProfilePreset) => {
    setEditingId(p.id);
    setLabel(p.label);
    setFormSeq((n) => n + 1);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="亲友临时试算管理"
      className="fixed inset-x-0 top-[40px] bottom-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-modal border border-slate-200/90 flex flex-col max-h-[86vh] overflow-hidden animate-fade-in">
        <div className="px-6 py-4 border-b border-slate-200/85 bg-[#FAFBFD] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200/90 text-amber-700 flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#0F172A]">亲友临时试算管理</h2>
              <p className="text-[12px] text-[#5B677A] mt-0.5">
                试算模式下只看匹配结果，与本人收藏、已读、报考进度和个人备忘完全隔离。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭亲友试算管理"
            className="p-1.5 rounded-lg text-[#5B677A] hover:bg-slate-200/70 hover:text-[#0F172A] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {!editingId ? (
            <>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-[#334155] tabular-nums">
                  已保存的亲友条件（{presets.length}/12）
                </span>
                <button
                  type="button"
                  onClick={startNew}
                  className="h-8 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建亲友试算
                </button>
              </div>

              {presets.length === 0 ? (
                <div className="rounded-xl border border-slate-200/85 bg-[#FAFBFD] p-8 text-center text-[12.5px] text-[#5B677A] space-y-1.5">
                  <div className="font-semibold text-[#0F172A]">还没有保存亲友试算条件</div>
                  <p>点击右上角「新建亲友试算」，输入表妹或朋友的学历、专业与年龄，即可独立试算可报岗位。</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {presets.map((p) => {
                    const isAct = activeTrialId === p.id;
                    const desc = [
                      p.profile.education ? EDU_LABEL[p.profile.education] : '',
                      p.profile.majors.join('、'),
                      p.profile.birthYearMonth ? `${p.profile.birthYearMonth}生` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <div
                        key={p.id}
                        className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 ${
                          isAct ? 'border-amber-300 bg-amber-50/55' : 'border-slate-200/85 bg-white'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-[#0F172A] flex items-center gap-2">
                            <span>{p.label}</span>
                            {isAct && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[11px] font-medium">
                                正在试算
                              </span>
                            )}
                          </div>
                          <div className="text-[12px] text-[#5B677A] mt-0.5 truncate">
                            {desc || '未填具体条件'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectPreset(p.id, p.label);
                              onClose();
                            }}
                            className="h-7 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            切换试算
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(p)}
                            className="h-7 px-2.5 rounded-lg border border-slate-200 hover:bg-[#F3F5F8] text-[#334155] text-[12px] cursor-pointer"
                          >
                            修改
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (window.confirm(`确定删除亲友试算「${p.label}」吗？`)) {
                                void onDeletePreset(p.id);
                              }
                            }}
                            className="p-1.5 rounded-lg text-[#5B677A] hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-4">
              <div>
                <label className="block text-[12.5px] font-semibold text-[#0F172A] mb-1.5">
                  亲友备注名称（如：表妹-计算机本科）
                </label>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="例如：表妹-计算机本科"
                  className="w-full h-9 rounded-xl border border-slate-200/95 px-3 text-[13px] focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
                />
              </div>
              <ProfileFormBody
                profile={editingPreset ? editingPreset.profile : { ...DEFAULT_CANDIDATE_PROFILE, enabled: true }}
                initToken={formSeq}
                submitLabel="保存并立即按此条件试算"
                showPauseAndReset={false}
                secondaryAction={{
                  label: '返回列表',
                  onClick: () => setEditingId(null),
                }}
                onSave={async (nextProfile) => {
                  const saved = await onSavePreset({
                    id: editingPreset?.id,
                    label: label.trim() || `亲友试算 ${presets.length + 1}`,
                    profile: { ...nextProfile, enabled: true },
                  });
                  setEditingId(null);
                  onSelectPreset(saved.id, saved.label);
                  onClose();
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
