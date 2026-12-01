/**
 * 阅读器打开一本书：预处理、解压、解析 OPF/目录，并给章节构建器提供读取接口。
 *
 * 读文件全部走后端命令，不经过 asset 协议，所以书库放在哪个目录、
 * 放行范围有没有覆盖到，都不影响图片和字体。
 */
import { platform } from "$lib/platform";
import { t } from "$lib/i18n.svelte";
import { acquireEpub, releaseEpub } from "$lib/epubCache";
import {
  parseContainerRootfilePath,
  parseNavDocument,
  parseNcxDocument,
  parseOpfPackage,
  type WebEpubNavItem,
} from "$lib/webEpub";
import { decodeBookText, type ChapterIo } from "./chapterDocument";

const READ_CONCURRENCY = 4;

export interface ReaderSpineEntry {
  path: string;
  title: string;
  /** 章节文件字节数，用来估算全书进度；未知时是 0 */
  size: number;
}

export interface ReaderTocEntry {
  title: string;
  /** -1 表示只是分组标题，没有对应章节 */
  spineIdx: number;
  /** 目录项指向章节内某个位置时的锚点 */
  fragment: string;
  children: ReaderTocEntry[];
}

export interface ReaderBook {
  /** 预处理后实际读取的路径 */
  epubPath: string;
  title: string;
  author: string;
  spine: ReaderSpineEntry[];
  toc: ReaderTocEntry[];
  io: ChapterIo;
}

export interface FileNode {
  path: string;
  size?: number;
  children?: FileNode[];
}

export function collectSizes(nodes: FileNode[], sizes: Map<string, number>) {
  for (const node of nodes) {
    if (node.children) collectSizes(node.children, sizes);
    else if (node.size) sizes.set(node.path, node.size);
  }
}

export function buildToc(
  items: WebEpubNavItem[],
  spinePaths: string[],
  titles: Map<string, string>,
): ReaderTocEntry[] {
  return items.map((item) => {
    // fullPath 解析时已经去掉了 #，锚点要从原始 href 取
    const path = (item.fullPath || "").split("#")[0];
    const fragment = (item.href || "").split("#")[1] ?? "";
    if (path && item.label && !titles.has(path)) titles.set(path, item.label);
    return {
      title: item.label || t("(未命名)"),
      spineIdx: path ? spinePaths.indexOf(path) : -1,
      fragment,
      children: buildToc(item.children ?? [], spinePaths, titles),
    };
  });
}

/** 书里声明了却没打包的资源很常见：读不到的路径不放进结果，章节照常显示 */
async function readFiles(
  epubPath: string,
  filePaths: string[],
): Promise<Record<string, Uint8Array>> {
  const result: Record<string, Uint8Array> = {};
  const queue = [...filePaths];
  const worker = async () => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      try {
        const data = await platform.invoke<ArrayBuffer>("read_epub_raw_file", {
          epubPath,
          filePath: path,
        });
        result[path] = new Uint8Array(data);
      } catch {
        // 留空即可，见函数注释
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(READ_CONCURRENCY, queue.length) }, worker),
  );
  return result;
}

function createIo(epubPath: string): ChapterIo {
  return {
    readTexts: async (filePaths) => {
      const files = await readFiles(epubPath, filePaths);
      const texts: Record<string, string> = {};
      for (const [path, bytes] of Object.entries(files)) {
        texts[path] = decodeBookText(bytes);
      }
      return texts;
    },
    readBinaries: (filePaths) => readFiles(epubPath, filePaths),
  };
}

/** 伪加密、文件名混淆要先修复；失败不致命，直接读原文件试试 */
async function prepareBook(sourcePath: string): Promise<string> {
  try {
    const prepared = await platform.invoke<{
      processedPath?: string;
      processed_path?: string;
    }>("prepare_epub_for_open", { epubPath: sourcePath });
    return prepared?.processedPath || prepared?.processed_path || sourcePath;
  } catch (error) {
    console.warn("prepare_epub_for_open 失败，继续:", error);
    return sourcePath;
  }
}

export async function openReaderBook(
  sourcePath: string,
  onStage: (message: string) => void,
  holder: string,
  signal?: AbortSignal,
): Promise<ReaderBook> {
  signal?.throwIfAborted();
  onStage("正在解压 EPUB…");
  const epubPath = await prepareBook(sourcePath);
  signal?.throwIfAborted();
  const tree = await acquireEpub<FileNode[]>(epubPath, holder);
  try {
    signal?.throwIfAborted();
    const book = await buildReaderBook(epubPath, tree, onStage);
    signal?.throwIfAborted();
    return book;
  } catch (error) {
    // 拿到了解压缓存但后续解析失败：这里释放掉，否则页面拿不到 book 就没人归还持有权
    releaseEpub(epubPath, holder);
    throw error;
  }
}

async function buildReaderBook(
  epubPath: string,
  tree: FileNode[],
  onStage: (message: string) => void,
): Promise<ReaderBook> {
  const sizes = new Map<string, number>();
  collectSizes(tree, sizes);
  const io = createIo(epubPath);

  onStage("解析目录…");
  const readText = async (path: string) => {
    const result = await io.readTexts([path]);
    const text = result[path];
    if (text === undefined) throw new Error(`文件不存在：${path}`);
    return text;
  };
  const opfPath = parseContainerRootfilePath(
    await readText("META-INF/container.xml"),
  );
  const pkg = parseOpfPackage(await readText(opfPath), opfPath);
  const spinePaths = pkg.spine
    .map((item) => item.manifest?.fullPath)
    .filter((path): path is string => !!path);
  if (!spinePaths.length) throw new Error(t("EPUB spine 为空，无法显示"));

  const titles = new Map<string, string>();
  let toc: ReaderTocEntry[] = [];
  const nav = pkg.manifest.find((item) =>
    item.properties.split(/\s+/).includes("nav"),
  );
  if (nav) {
    try {
      const source = await readText(nav.fullPath);
      const items = parseNavDocument(source, nav.fullPath);
      toc = buildToc(items, spinePaths, titles);
    } catch (error) {
      console.warn("解析 nav 失败:", error);
    }
  }
  if (!toc.length) {
    const ncx = pkg.manifest.find(
      (item) =>
        item.mediaType === "application/x-dtbncx+xml" ||
        item.fullPath.endsWith(".ncx"),
    );
    if (ncx) {
      try {
        const source = await readText(ncx.fullPath);
        const items = parseNcxDocument(source, ncx.fullPath);
        toc = buildToc(items, spinePaths, titles);
      } catch (error) {
        console.warn("解析 NCX 失败:", error);
      }
    }
  }
  if (!toc.length) {
    toc = spinePaths.map((_, index) => ({
      title: t("第 {index} 节", { index: index + 1 }),
      spineIdx: index,
      fragment: "",
      children: [],
    }));
  }

  return {
    epubPath,
    title: (pkg.metadata.title || "").trim() || t("未命名"),
    author: (pkg.metadata.creator || "").trim(),
    spine: spinePaths.map((path) => ({
      path,
      title: titles.get(path) || "",
      size: sizes.get(path) ?? 0,
    })),
    toc,
    io,
  };
}
