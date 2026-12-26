import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MainView } from '../components/AppSidebar';

const SIDEBAR_EXPANDED_W = 216;
const SIDEBAR_COLLAPSED_W = 64;
const MIN_DETAIL_W = 520;
const MIN_LIST_W = 360;
const MAX_LIST_W_CAP = 540;
const DEFAULT_LIST_W = 424;

export interface LayoutState {
  viewportWidth: number;
  sidebarCollapsed: boolean;
  effectiveSidebarCollapsed: boolean;
  canToggleSidebar: boolean;
  sidebarWidth: number;
  listPaneWidth: number;
  maxListPaneWidth: number;
  detailMode: 'inline' | 'drawer';
  focusReading: boolean;
  isDraggingSplit: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  setFocusReading: (val: boolean | ((prev: boolean) => boolean)) => void;
  hydratePrefs: (prefs: { sidebarCollapsed?: boolean; listPaneWidth?: number }) => void;
  onSplitterPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
}

/**
 * 四态自适应桌面布局控制器（解决 P1-03 1160px/600px 宽度冲突 + P1-06 拖拽仅松手写库）
 * - >= 1200px：完整三栏（可手动折侧栏）
 * - 1040px ~ 1199px：自动折侧栏(64px)，保双栏阅读
 * - < 1040px（含 920px 1920半屏）：优雅退化为列表 + 抽屉
 * - 专注阅读态：临时隐藏侧栏与列表，全宽阅读长公告与岗位表
 */
export function useLayoutPrefs(
  activeView: MainView,
  onPersist: (patch: { sidebarCollapsed?: boolean; listPaneWidth?: number }) => void
): LayoutState {
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1380
  );
  const [userSidebarCollapsed, setUserSidebarCollapsed] = useState(false);
  const [preferredListWidth, setPreferredListWidth] = useState(DEFAULT_LIST_W);
  const [focusReading, setFocusReading] = useState(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const liveWidthRef = useRef(preferredListWidth);
  liveWidthRef.current = preferredListWidth;
  const userCollapsedRef = useRef(userSidebarCollapsed);
  userCollapsedRef.current = userSidebarCollapsed;
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  // 切换出在报看板或退化到抽屉态时自动退出专注阅读
  const detailMode: 'inline' | 'drawer' =
    activeView === 'board' && viewportWidth >= 1040 ? 'inline' : 'drawer';

  useEffect(() => {
    if (detailMode !== 'inline' && focusReading) {
      setFocusReading(false);
    }
  }, [detailMode, focusReading]);

  const canToggleSidebar = viewportWidth >= 1200;
  const effectiveSidebarCollapsed = userSidebarCollapsed || !canToggleSidebar;
  const sidebarWidth = effectiveSidebarCollapsed ? SIDEBAR_COLLAPSED_W : SIDEBAR_EXPANDED_W;

  // 右栏详情硬保底 >= 520px，动态计算左列表允许最大宽
  const maxListPaneWidth = useMemo(() => {
    const avail = Math.max(0, viewportWidth - sidebarWidth - 1);
    return Math.min(MAX_LIST_W_CAP, Math.max(MIN_LIST_W, avail - MIN_DETAIL_W));
  }, [viewportWidth, sidebarWidth]);

  const listPaneWidth = Math.min(maxListPaneWidth, Math.max(MIN_LIST_W, preferredListWidth));

  const hydratePrefs = useCallback((prefs: { sidebarCollapsed?: boolean; listPaneWidth?: number }) => {
    if (typeof prefs.sidebarCollapsed === 'boolean') {
      setUserSidebarCollapsed(prefs.sidebarCollapsed);
    }
    if (typeof prefs.listPaneWidth === 'number' && Number.isFinite(prefs.listPaneWidth)) {
      setPreferredListWidth(Math.min(MAX_LIST_W_CAP, Math.max(MIN_LIST_W, Math.round(prefs.listPaneWidth))));
    }
  }, []);

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      setUserSidebarCollapsed(collapsed);
      onPersist({ sidebarCollapsed: collapsed });
    },
    [onPersist]
  );

  const toggleSidebar = useCallback(() => {
    if (window.innerWidth < 1200) return;
    const next = !userCollapsedRef.current;
    userCollapsedRef.current = next;
    setUserSidebarCollapsed(next);
    onPersist({ sidebarCollapsed: next });
  }, [onPersist]);

  const onSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (detailMode !== 'inline') return;
      e.preventDefault();
      dragCleanupRef.current?.();
      const startX = e.clientX;
      const startW = listPaneWidth;
      setIsDraggingSplit(true);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev: PointerEvent) => {
        const delta = ev.clientX - startX;
        const clamped = Math.min(maxListPaneWidth, Math.max(MIN_LIST_W, Math.round(startW + delta)));
        setPreferredListWidth(clamped);
        liveWidthRef.current = clamped;
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        setIsDraggingSplit(false);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
      };

      const onUp = () => {
        cleanup();
        onPersist({ listPaneWidth: liveWidthRef.current });
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [detailMode, listPaneWidth, maxListPaneWidth, onPersist]
  );

  return {
    viewportWidth,
    sidebarCollapsed: userSidebarCollapsed,
    effectiveSidebarCollapsed,
    canToggleSidebar,
    sidebarWidth,
    listPaneWidth,
    maxListPaneWidth,
    detailMode,
    focusReading,
    isDraggingSplit,
    setSidebarCollapsed,
    toggleSidebar,
    setFocusReading,
    hydratePrefs,
    onSplitterPointerDown,
  };
}
