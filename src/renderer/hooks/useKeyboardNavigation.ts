import { useEffect } from 'react';
import { MainView } from '../components/AppSidebar';

interface KeyboardNavOptions {
  activeView: MainView;
  detailMode: 'inline' | 'drawer';
  focusReading: boolean;
  selectedId: string | null;
  itemIds: string[];
  hasAnyModalOpen: boolean;
  onFocusSearch: () => void;
  onCloseTopModal: () => boolean;
  onExitFocusReading: () => void;
  onCloseDrawer: () => void;
  onNavigateItem: (nextId: string, nextIndex: number) => void;
}

/**
 * 全局快捷键优先级栈（P1-05）：
 * 1. 输入法组合态 (isComposing) / defaultPrevented 放行
 * 2. 下拉菜单 / 筛选浮层 (data-popover-open / role="listbox") 优先消费
 * 3. 灯箱 / 全表 / 设置 / 档案 / 试算 / 更新弹窗按顶层依次关闭
 * 4. 专注阅读态按 Esc 退回双栏；抽屉态按 Esc 关抽屉；宽屏常驻内联态按 Esc 不清空右栏详情
 * 5. 列表上下键仅在无弹层、非输入焦点的在报看板下生效，并跨越分页自动扩容滚动
 */
export function useKeyboardNavigation({
  activeView,
  detailMode,
  focusReading,
  selectedId,
  itemIds,
  hasAnyModalOpen,
  onFocusSearch,
  onCloseTopModal,
  onExitFocusReading,
  onCloseDrawer,
  onNavigateItem,
}: KeyboardNavOptions): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;

      // Ctrl/Cmd + F 或 Ctrl/Cmd + K 聚焦全局搜索（若存在弹窗或全屏岗位表/灯箱浮层则不劫持）
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'k')) {
        const hasOverlay = Boolean(document.querySelector('[data-detail-overlay="true"]'));
        if (!hasAnyModalOpen && !hasOverlay) {
          e.preventDefault();
          onFocusSearch();
        }
        return;
      }

      // 若存在自定义下拉/筛选浮层打开，交由浮层自行消费 Esc/方向键
      const hasOpenPopover = Boolean(document.querySelector('[data-popover-open="true"]'));
      if (hasOpenPopover) return;

      // 若灯箱或全屏岗位表弹窗在 DOM 中挂载（z-50），让它们自己处理 Esc
      const hasDetailOverlay = Boolean(document.querySelector('[data-detail-overlay="true"]'));
      if (hasDetailOverlay) return;

      if (e.key === 'Escape') {
        if (onCloseTopModal()) {
          e.preventDefault();
          return;
        }
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
          activeEl.blur();
          return;
        }
        if (focusReading) {
          e.preventDefault();
          onExitFocusReading();
          return;
        }
        if (detailMode === 'drawer' && selectedId) {
          e.preventDefault();
          onCloseDrawer();
        }
        return;
      }

      if (hasAnyModalOpen) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable ||
        target?.closest('[role="dialog"], [role="listbox"], [role="menu"]')
      ) {
        return;
      }

      if (activeView !== 'board' || itemIds.length === 0) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = selectedId ? itemIds.indexOf(selectedId) : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(itemIds.length - 1, curIdx + 1)
            : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
        const nextId = itemIds[nextIdx];
        if (nextId && nextId !== selectedId) {
          onNavigateItem(nextId, nextIdx);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeView,
    detailMode,
    focusReading,
    selectedId,
    itemIds,
    hasAnyModalOpen,
    onFocusSearch,
    onCloseTopModal,
    onExitFocusReading,
    onCloseDrawer,
    onNavigateItem,
  ]);
}
