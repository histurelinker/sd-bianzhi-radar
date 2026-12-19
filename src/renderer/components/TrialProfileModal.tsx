import React, { useState } from 'react';
import { Plus, Trash2, UserCheck, Users, X } from 'lucide-react';
import { CandidateProfile, TrialProfilePreset } from '@shared/types';
import { DEFAULT_CANDIDATE_PROFILE, EDU_LABEL } from '@shared/matcher';
import { ProfileFormBody } from './ProfileFormBody';

interface Props {
  open: boolean;
  presets: TrialProfilePreset[];
  activeTrialId: string | null;
  onClose: () => void;
  onSelectPreset: (id: string) => void;
  onSavePreset: (preset: { id?: string; label: string; profile: CandidateProfile }) => Promise<TrialProfilePreset>;
  onDeletePreset: (id: string) => Promise<void>;
}

/**
 * 亲友临时试算条件管理弹窗（D4 / H09）：
 * 支持保存多个亲友条件快速切换试算，彻底与本人收藏/进度/笔记隔离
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col max-h-[88vh] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-amber-50/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">帮亲友临时试算可报岗位</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                试算模式下只看匹配结果，绝不会改动或暴露你的收藏、报考进度和个人备注。
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-white hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!editingId ? (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">
                  已保存的亲友试算条件（{presets.length}/12）
                </span>
                <button
                  type="button"
                  onClick={startNew}
                  className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建亲友试算
                </button>
              </div>

              {presets.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500 space-y-2">
                  <p>还没有保存亲友试算条件。</p>
                  <p>点击右上角「新建亲友试算」，输入表妹/同学的学历、专业和年龄，即可秒看她能报哪些岗位。</p>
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
                          isAct ? 'border-amber-400 bg-amber-50/60' : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                            <span>{p.label}</span>
                            {isAct && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-200 text-amber-950 text-[10px] font-bold">
                                正在试算
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 truncate">
                            {desc || '未填具体条件'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectPreset(p.id);
                              onClose();
                            }}
                            className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            切换试算
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(p)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs cursor-pointer"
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
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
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
              <div className="flex items-center justify-between">
                <div className="flex-1 mr-3">
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    给这位亲友起个好记的名字（如：表妹小王、朋友张三）
                  </label>
                  <input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="例如：表妹-计算机本科"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-amber-500"
                  />
                </div>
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
                  onSelectPreset(saved.id);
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
