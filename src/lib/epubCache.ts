/**
 * EPUB 解压缓存的持有权。
 *
 * 阅读器、EPUB 编辑器、手机版文件编辑器共用同一份解压缓存（后端 `EPUB_CACHE`，
 * 键是 processed path）。`EPUB_CACHE` 是 Rust static，进程退出不会跑 Drop，不主动
 * 释放的话每本打开过的书都会在 `_data/extract/epub_*` 留一份完整副本 —— 跨会话
 * 只增不减（启动时会整体清扫，见 `epub::sweep_stale_extractions`）。
 *
 * 会话内回收则靠引用计数：每个页面实例拿一个唯一 holder，打开时登记、卸载时摘除，
 * 最后一个持有者走了后端才删目录。没有这层计数的话，先关的窗口会把后开窗口正在
 * 用的解压目录一起删掉（多窗口共享同一进程）。holder 由实例随机生成，所以同一本书
 * 被多个标签/窗口打开时互不影响。
 */
import { platform } from "$lib/platform";

/** 每个页面实例一个，用来在共享缓存里标识「我也在用这本书」 */
export function createEpubHolder(): string {
  try {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
      return `holder-${crypto.randomUUID()}`;
    }
  } catch {
    // 极老的 WebView 没有 randomUUID，下面兜底
  }
  return `holder-${Math.random().toString(36).slice(2)}-${performance.now()}`;
}

/**
 * 登记持有权并取回文件树。封装 `extract_epub`，保证 holder 一定随之传入 ——
 * 漏传会让后端的引用计数把自己算漏，最终把别人在用的目录删掉。
 */
export function acquireEpub<T>(epubPath: string, holder: string): Promise<T> {
  return platform.invoke<T>("extract_epub", { epubPath, holder });
}

/** 卸载时摘除持有权，最后一个持有者走了后端才真正删除解压目录 */
export function releaseEpub(epubPath: string, holder: string): void {
  if (!epubPath) return;
  void platform
    .invoke("release_epub", { epubPath, holder })
    .catch((error: unknown) => {
      // 释放失败只是磁盘垃圾，不影响功能，别让未捕获拒绝冒到控制台
      console.warn("释放 EPUB 缓存失败:", epubPath, error);
    });
}
