import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SessionMode } from '@shared/types';

export type NoteSaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'readonly';

export interface NoteDraftEntry {
  value: string;
  dirty: boolean;
  status: NoteSaveStatus;
  rev: number;
}

/**
 * 公告备忘防丢草稿管理器（P0-02）：
 * - 按 announcementId 独立维护未落盘草稿与版本号，彻底杜绝切换公告时丢笔记或串写到新公告
 * - 切公告/切档案/切页面/关窗前主动 flush 未保存草稿
 * - 校验主进程真实返回 ok，只读保护模式下绝不伪装“已自动保存”
 */
export function useNoteDraftStore(
  sessionMode: SessionMode,
  persistNote: (id: string, note: string) => Promise<{ ok: boolean }>
) {
  const [entries, setEntries] = useState<Record<string, NoteDraftEntry>>({});
  const entriesRef = useRef<Record<string, NoteDraftEntry>>({});
  entriesRef.current = entries;

  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const sessionRef = useRef(sessionMode);
  sessionRef.current = sessionMode;

  const commitId = useCallback(
    async (id: string) => {
      if (sessionRef.current === 'trial') return;
      const timer = timersRef.current.get(id);
      if (timer) {
        clearTimeout(timer);
        timersRef.current.delete(id);
      }
      const cur = entriesRef.current[id];
      if (!cur || !cur.dirty) return;
      const targetRev = cur.rev;
      const targetVal = cur.value;

      setEntries((prev) => {
        const existing = prev[id];
        if (!existing) return prev;
        return { ...prev, [id]: { ...existing, status: 'saving' } };
      });

      try {
        const res = await persistNote(id, targetVal);
        setEntries((prev) => {
          const latest = prev[id];
          if (!latest || latest.rev !== targetRev) return prev;
          if (!res.ok) {
            return { ...prev, [id]: { ...latest, dirty: true, status: 'readonly' } };
          }
          return { ...prev, [id]: { ...latest, dirty: false, status: 'saved' } };
        });
      } catch {
        setEntries((prev) => {
          const latest = prev[id];
          if (!latest || latest.rev !== targetRev) return prev;
          return { ...prev, [id]: { ...latest, dirty: true, status: 'error' } };
        });
      }
    },
    [persistNote]
  );

  const updateDraft = useCallback(
    (id: string, nextValue: string) => {
      if (sessionRef.current === 'trial') return;
      setEntries((prev) => {
        const prevRev = prev[id]?.rev || 0;
        const nextEntry: NoteDraftEntry = {
          value: nextValue,
          dirty: true,
          status: 'saving',
          rev: prevRev + 1,
        };
        const updated = { ...prev, [id]: nextEntry };
        entriesRef.current = updated;
        return updated;
      });

      const oldTimer = timersRef.current.get(id);
      if (oldTimer) clearTimeout(oldTimer);
      const t = setTimeout(() => {
        timersRef.current.delete(id);
        void commitId(id);
      }, 450);
      timersRef.current.set(id, t);
    },
    [commitId]
  );

  const flushNote = useCallback(
    async (id: string | null) => {
      if (!id) return;
      await commitId(id);
    },
    [commitId]
  );

  const flushAll = useCallback(async () => {
    const dirtyIds = Object.entries(entriesRef.current)
      .filter(([, e]) => e.dirty)
      .map(([id]) => id);
    await Promise.all(dirtyIds.map((id) => commitId(id)));
  }, [commitId]);

  const getDraft = useCallback(
    (id: string | null, serverValue: string): { value: string; status: NoteSaveStatus; dirty: boolean } => {
      if (!id) return { value: '', status: 'idle', dirty: false };
      const entry = entries[id];
      if (!entry) return { value: serverValue, status: 'idle', dirty: false };
      if (entry.dirty || entry.status === 'saving' || entry.status === 'error' || entry.status === 'readonly') {
        return { value: entry.value, status: entry.status, dirty: entry.dirty };
      }
      // 已落盘态：若服务端值与已存值一致展示 saved，否则使用最新服务端值
      if (entry.value === serverValue) {
        return { value: entry.value, status: entry.status, dirty: false };
      }
      return { value: serverValue, status: 'idle', dirty: false };
    },
    [entries]
  );

  // 窗口卸载前兜底落盘所有脏草稿
  useEffect(() => {
    const onBeforeUnload = () => {
      void flushAll();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      for (const t of timersRef.current.values()) clearTimeout(t);
      timersRef.current.clear();
    };
  }, [flushAll]);

  return useMemo(
    () => ({
      getDraft,
      updateDraft,
      flushNote,
      flushAll,
      retryNote: commitId,
    }),
    [getDraft, updateDraft, flushNote, flushAll, commitId]
  );
}
