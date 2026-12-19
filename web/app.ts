import hljs from "highlight.js";
import "highlight.js/styles/github.css";
import mermaid from "mermaid";
import {
  countFiles,
  filterTree,
  findFirstFile,
  isDirectoryCollapsed,
  type TreeNode,
} from "./tree.ts";

function mustElement<T extends Element>(selector: string, type: { new (): T }): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Missing required element: ${selector}`);
  return element;
}

const treeEl = mustElement("#tree", HTMLElement);
const searchInput = mustElement("#search", HTMLInputElement);
const statusEl = mustElement("#status", HTMLElement);
const contentEl = mustElement("#content", HTMLElement);
const viewerEl = mustElement(".viewer", HTMLElement);
const tocEl = mustElement("#toc", HTMLElement);
const tocListEl = mustElement("#toc-list", HTMLElement);
const narrowLayout = window.matchMedia("(max-width: 900px)");

let fullTree: TreeNode[] = [];
let filteredTree: TreeNode[] = [];
let matchedSet = new Set<string>();
let currentQuery = "";
let currentPath = "";
let renderGeneration = 0;
let mermaidSequence = 0;
let tocHeadings: HTMLHeadingElement[] = [];
let tocUpdateScheduled = false;
const collapsedDirectoryStorageKey = "notae:collapsed-directories";
const sidebarHiddenStorageKey = "notae:sidebar-hidden";
const collapsedDirectories = loadCollapsedDirectories();

mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
});

const debounce = <Args extends unknown[]>(fn: (...args: Args) => Promise<void>, delay = 150) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: Args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void fn(...args);
    }, delay);
  };
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return ch;
    }
  });

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function loadCollapsedDirectories(): Set<string> {
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(collapsedDirectoryStorageKey) || "[]");
    return new Set(
      Array.isArray(paths) ? paths.filter((path): path is string => typeof path === "string") : [],
    );
  } catch {
    return new Set<string>();
  }
}

function saveCollapsedDirectories() {
  try {
    localStorage.setItem(collapsedDirectoryStorageKey, JSON.stringify([...collapsedDirectories]));
  } catch {
    // Folding still works for the current page when storage is unavailable.
  }
}

function treeToHtml(nodes: TreeNode[], isRoot = false): string {
  const items = nodes
    .map((node) => {
      if (node.type === "dir") {
        const isCollapsed = isDirectoryCollapsed(node.path, currentQuery, collapsedDirectories);
        return `<li class="dir">
        <button class="dir-label" data-dir="${escapeHtml(node.path)}" aria-expanded="${!isCollapsed}">
          <span class="tree-icon dir-icon" aria-hidden="true"></span>
          <span class="dir-name">${escapeHtml(node.name)}</span>
        </button>
        <div class="dir-children"${isCollapsed ? " hidden" : ""}>
          ${treeToHtml(node.children || [])}
        </div>
      </li>`;
      }

      const classes = [
        "file",
        node.path === currentPath ? "active" : "",
        matchedSet.size && matchedSet.has(node.path) ? "matched" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `<li class="file-item">
      <button class="${classes}" data-file="${escapeHtml(node.path)}">
        <span class="tree-icon file-icon" aria-hidden="true"></span>
        <span class="file-name">${escapeHtml(node.name)}</span>
      </button>
    </li>`;
    })
    .join("");

  return `<ul class="tree-list${isRoot ? " root" : ""}">${items}</ul>`;
}

function renderTree() {
  if (!filteredTree.length) {
    treeEl.innerHTML = currentQuery
      ? '<div class="empty">No matches found.</div>'
      : '<div class="empty">No markdown files found.</div>';
    statusEl.textContent = currentQuery ? "0 files matched" : "0 markdown files";
    return;
  }

  treeEl.innerHTML = treeToHtml(filteredTree, true);
  const count = currentQuery ? matchedSet.size : countFiles(fullTree);
  statusEl.textContent = currentQuery
    ? `${count} file${count === 1 ? "" : "s"} matched`
    : `${count} markdown file${count === 1 ? "" : "s"}`;
}

function hasLayout(db: object): db is { getData(): unknown } {
  return "getData" in db && typeof db.getData === "function";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTreeNode(value: unknown): value is TreeNode {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.path !== "string")
    return false;
  return (
    value.type === "file" ||
    (value.type === "dir" && Array.isArray(value.children) && value.children.every(isTreeNode))
  );
}

type OpenFileOptions = {
  updateUrl?: boolean;
  replace?: boolean;
  hash?: string;
};

async function fetchTree(options: { openInitial?: boolean } = {}) {
  const res = await fetch("/api/tree");
  if (!res.ok) throw new Error("Could not load the Markdown tree");
  const data: unknown = await res.json();
  if (!isRecord(data) || !Array.isArray(data.tree) || !data.tree.every(isTreeNode))
    throw new Error("Invalid Markdown tree");
  fullTree = data.tree;
  if (currentQuery) await runSearch(currentQuery);
  else {
    matchedSet = new Set<string>();
    filteredTree = fullTree;
    renderTree();
  }

  if (!options.openInitial) return;

  const urlPath = getPathFromUrl();
  if (urlPath) {
    await openFile(urlPath, { updateUrl: false, hash: window.location.hash });
    return;
  }

  const first = findFirstFile(fullTree);
  if (first) await openFile(first, { updateUrl: true, replace: true });
}

async function runSearch(query: string) {
  if (!query) {
    matchedSet = new Set<string>();
    filteredTree = fullTree;
    renderTree();
    return;
  }

  const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error("Search failed");
  const data: unknown = await res.json();
  if (
    !isRecord(data) ||
    !Array.isArray(data.matches) ||
    !data.matches.every((path: unknown) => typeof path === "string")
  )
    throw new Error("Invalid search results");
  matchedSet = new Set(data.matches);
  filteredTree = filterTree(fullTree, matchedSet);
  renderTree();
}

function closeDocumentDialogs() {
  document
    .querySelectorAll<HTMLDialogElement>("dialog.markdown-mermaid-dialog")
    .forEach((dialog) => {
      if (dialog.open) dialog.close();
      else dialog.remove();
    });
}

async function openFile(path: string, options: OpenFileOptions = {}) {
  const generation = ++renderGeneration;
  closeDocumentDialogs();
  currentPath = path;
  contentEl.innerHTML = '<div class="empty-state">Loading…</div>';

  try {
    const res = await fetch(`/api/render?path=${encodeURIComponent(path)}`);
    if (!res.ok) throw new Error(await res.text());
    const data: unknown = await res.json();
    if (!isRecord(data) || typeof data.html !== "string") throw new Error("Invalid document");
    if (generation !== renderGeneration) return;

    contentEl.innerHTML = data.html || "<p>No content.</p>";
    prepareDocument(path, generation);
    renderTree();
    if (narrowLayout.matches) window.scrollTo(0, 0);
    else viewerEl.scrollTop = 0;

    const heading = contentEl.querySelector("h1, h2, h3, h4, h5, h6");
    const fallbackTitle = (path.split("/").pop() ?? path).replace(/\.(?:md|markdown)$/i, "");
    document.title = `${heading?.textContent.trim() || fallbackTitle} — Notæ`;

    if (options.updateUrl !== false) {
      updateUrl(path, options.replace === true, options.hash || "");
    }

    const hash = options.hash || "";
    if (hash) requestAnimationFrame(() => jumpToHash(hash, false));
  } catch (error) {
    if (generation !== renderGeneration) return;
    const message = error instanceof Error ? error.message : String(error);
    contentEl.innerHTML = `<div class="empty-state"><div class="empty-title">Could not open file</div><div class="empty-sub">${escapeHtml(message)}</div></div>`;
  }
}

function prepareDocument(path: string, generation: number) {
  rewriteLocalUrls(path);
  ensureHeadingIds();
  highlightCode();
  enhanceCodeBlocks();
  enhanceTables();
  buildToc();
  clearHighlights(contentEl);
  if (currentQuery) highlightText(contentEl, currentQuery);
  trackWideBlocks();
  void renderMermaidDiagrams(generation);
}

function clearHighlights(root: ParentNode) {
  root.querySelectorAll("mark.search-hit").forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
    parent.normalize();
  });
}

function highlightText(root: HTMLElement, query: string) {
  if (!query) return;
  const regex = new RegExp(escapeRegExp(query), "gi");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue?.trim()) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest("code, pre, mark, script, style")) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const nodes: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text) nodes.push(walker.currentNode);
  }

  nodes.forEach((node) => {
    const text = node.nodeValue ?? "";
    regex.lastIndex = 0;
    if (!regex.test(text)) return;
    regex.lastIndex = 0;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    for (const match of text.matchAll(regex)) {
      if (match.index > lastIndex) fragment.append(text.slice(lastIndex, match.index));
      const mark = document.createElement("mark");
      mark.className = "search-hit";
      mark.textContent = match[0];
      fragment.append(mark);
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) fragment.append(text.slice(lastIndex));
    node.replaceWith(fragment);
  });
}

function encodePath(path: string) {
  return path.split("/").map(encodeURIComponent).join("/");
}

function decodePath(path: string) {
  return path.split("/").map(decodeURIComponent).join("/");
}

function getPathFromUrl(): string {
  const raw = window.location.pathname.replace(/^\/+/, "");
  return raw ? decodePath(raw) : "";
}

function updateUrl(path: string, replace = false, hash = "") {
  const method = replace ? "replaceState" : "pushState";
  window.history[method]({ path }, "", `/${encodePath(path)}${hash}`);
}

function resolveRelativePath(
  value: string,
  documentPath: string,
): { path: string; hash: string } | null {
  try {
    const base = new URL(`/${encodePath(documentPath)}`, "http://notae.local");
    const resolved = new URL(value, base);
    return {
      path: decodePath(resolved.pathname.replace(/^\/+/, "")),
      hash: resolved.hash,
    };
  } catch {
    return null;
  }
}

function isExternalUrl(value: string) {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value);
}

function rewriteLocalUrls(path: string) {
  contentEl.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((link) => {
    const href = link.getAttribute("href");
    if (!href || isExternalUrl(href)) return;
    if (href.startsWith("#")) {
      link.href = `/${encodePath(path)}${href}`;
      link.dataset.documentHash = href;
      return;
    }
    const resolved = resolveRelativePath(href, path);
    if (!resolved) return;

    if (/\.(?:md|markdown)$/i.test(resolved.path)) {
      link.href = `/${encodePath(resolved.path)}${resolved.hash}`;
      link.dataset.documentPath = resolved.path;
      link.dataset.documentHash = resolved.hash;
    } else {
      link.href = `/api/asset?path=${encodeURIComponent(resolved.path)}${resolved.hash}`;
    }
  });

  contentEl
    .querySelectorAll<HTMLImageElement | HTMLMediaElement | HTMLSourceElement>(
      "img[src], audio[src], video[src], source[src]",
    )
    .forEach((asset) => {
      const src = asset.getAttribute("src");
      if (!src || src.startsWith("data:") || src.startsWith("blob:") || isExternalUrl(src)) return;
      const resolved = resolveRelativePath(src, path);
      if (resolved) asset.src = `/api/asset?path=${encodeURIComponent(resolved.path)}`;
    });
}

function ensureHeadingIds() {
  const headings = Array.from(
    contentEl.querySelectorAll<HTMLHeadingElement>("h1, h2, h3, h4, h5, h6"),
  );
  const used = new Set(
    Array.from(contentEl.querySelectorAll<HTMLElement>("[id]"), (element) => element.id).filter(
      Boolean,
    ),
  );

  headings.forEach((heading) => {
    if (heading.id) return;
    const base =
      heading.textContent
        .trim()
        .toLowerCase()
        .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
        .replace(/^-+|-+$/g, "") || "section";
    let id = base;
    let suffix = 1;
    while (used.has(id)) id = `${base}-${++suffix}`;
    used.add(id);
    heading.id = id;
  });
}

function languageFor(code: HTMLElement): string | undefined {
  const languageClass = Array.from(code.classList).find((name) => name.startsWith("language-"));
  const requested = languageClass?.slice("language-".length).toLowerCase();
  const aliases: Record<string, string> = {
    "emacs-lisp": "lisp",
    text: "plaintext",
    shell: "bash",
  };
  return requested ? aliases[requested] || requested : undefined;
}

function highlightCode() {
  contentEl.querySelectorAll<HTMLElement>("pre > code").forEach((code) => {
    const language = languageFor(code);
    if (language === "mermaid" || code.classList.contains("nohighlight")) return;

    const result =
      language && hljs.getLanguage(language)
        ? hljs.highlight(code.textContent, { language, ignoreIllegals: true })
        : hljs.highlightAuto(code.textContent);
    code.innerHTML = result.value;
    code.classList.add("hljs");
  });
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const staging = document.createElement("textarea");
    staging.value = text;
    staging.readOnly = true;
    staging.className = "clipboard-staging";
    document.body.append(staging);
    staging.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      staging.remove();
    }
  }
}

function enhanceCodeBlocks() {
  contentEl.querySelectorAll<HTMLPreElement>("pre").forEach((pre) => {
    if (pre.querySelector(":scope > code.language-mermaid") || !pre.textContent.trim()) return;
    const wrapper = document.createElement("div");
    wrapper.className = "markdown-code-block";
    pre.replaceWith(wrapper);
    wrapper.append(pre);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "markdown-code-copy";
    button.textContent = "Copy";
    button.title = "Copy code to clipboard";
    button.setAttribute("aria-label", "Copy code to clipboard");
    let timer = 0;
    button.addEventListener("click", () => void copyCode());
    async function copyCode() {
      const copied = await copyText(pre.textContent);
      clearTimeout(timer);
      button.dataset.state = copied ? "copied" : "failed";
      button.textContent = copied ? "Copied" : "Failed";
      timer = window.setTimeout(() => {
        delete button.dataset.state;
        button.textContent = "Copy";
      }, 1500);
    }
    wrapper.append(button);
  });
}

const wideBlockSelector = ".markdown-table-wrapper, .markdown-mermaid, details";

// Wide blocks may grow past their parent; center those on the text column
// rather than on a list item or quote they are nested in.
function placeWideBlocks() {
  const column = contentEl.getBoundingClientRect();
  const columnCenter = column.left + column.width / 2;
  contentEl.querySelectorAll<HTMLElement>(wideBlockSelector).forEach((block) => {
    const parent = block.parentElement;
    block.style.removeProperty("--wide-shift");
    if (!parent || parent.closest("details[open]")) return;
    const style = getComputedStyle(parent);
    const left =
      parent.getBoundingClientRect().left + parent.clientLeft + parseFloat(style.paddingLeft);
    const right =
      left + parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const width = block.offsetWidth;
    if (width <= right - left + 0.5) return;
    const shift = Math.min(left, Math.max(right - width, columnCenter - width / 2)) - left;
    if (Math.abs(shift) >= 0.5) block.style.setProperty("--wide-shift", `${shift}px`);
  });
}

const wideBlockObserver = new ResizeObserver(() => placeWideBlocks());

function trackWideBlocks() {
  wideBlockObserver.disconnect();
  wideBlockObserver.observe(contentEl);
  contentEl
    .querySelectorAll<HTMLElement>(wideBlockSelector)
    .forEach((block) => wideBlockObserver.observe(block));
  placeWideBlocks();
}

function enhanceTables() {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const minimumColumnWidth = 48;

  const prepareColumns = (table: HTMLTableElement): HTMLTableColElement => {
    let colgroup = table.querySelector<HTMLTableColElement>(":scope > colgroup");
    if (!colgroup) {
      colgroup = document.createElement("colgroup");
      table.prepend(colgroup);
    }
    const headerRow = table.tHead?.rows.item(table.tHead.rows.length - 1);
    if (!headerRow) return colgroup;
    const headers = Array.from(headerRow.cells);
    while (colgroup.children.length < headers.length)
      colgroup.append(document.createElement("col"));
    if (!table.dataset.columnsSized) {
      const tableWidth = table.getBoundingClientRect().width;
      headers.forEach((header, index) => {
        const column = colgroup.children.item(index);
        if (column instanceof HTMLTableColElement)
          column.style.width = `${header.getBoundingClientRect().width}px`;
      });
      table.style.tableLayout = "fixed";
      table.style.width = `${tableWidth}px`;
      table.dataset.columnsSized = "true";
    }
    return colgroup;
  };

  const resizeColumn = (table: HTMLTableElement, columnIndex: number, delta: number) => {
    const column = prepareColumns(table).children.item(columnIndex);
    if (!(column instanceof HTMLTableColElement)) return;
    const oldWidth = parseFloat(column.style.width);
    const newWidth = Math.max(minimumColumnWidth, oldWidth + delta);
    const tableWidth = table.getBoundingClientRect().width;
    column.style.width = `${newWidth}px`;
    table.style.width = `${tableWidth + newWidth - oldWidth}px`;
    table.tHead?.rows
      .item(table.tHead.rows.length - 1)
      ?.cells.item(columnIndex)
      ?.querySelector(".markdown-column-resizer")
      ?.setAttribute("aria-valuenow", String(Math.round(newWidth)));
  };

  contentEl.querySelectorAll<HTMLTableElement>("table").forEach((table) => {
    if (!table.tHead || !table.tBodies.length) return;
    const wrapper = document.createElement("div");
    wrapper.className = "markdown-table-wrapper";
    table.before(wrapper);
    wrapper.append(table);

    const headerRow = table.tHead.rows.item(table.tHead.rows.length - 1);
    if (!headerRow) return;
    const headers = Array.from(headerRow.cells);
    let columnIndex = 0;
    headers.forEach((header) => {
      const currentColumn = columnIndex;
      columnIndex += header.colSpan;
      if (header.colSpan !== 1) return;

      const label = header.textContent.trim();
      header.classList.add("markdown-sortable");
      header.tabIndex = 0;
      header.setAttribute("aria-sort", "none");
      header.title = "Click to sort; drag the edge to resize";

      const sort = () => {
        const ascending = header.dataset.sortDirection !== "ascending";
        table.querySelectorAll<HTMLTableCellElement>("thead th").forEach((other) => {
          delete other.dataset.sortDirection;
          other.setAttribute("aria-sort", "none");
        });
        header.dataset.sortDirection = ascending ? "ascending" : "descending";
        header.setAttribute("aria-sort", header.dataset.sortDirection);
        const direction = ascending ? 1 : -1;
        Array.from(table.tBodies).forEach((body) => {
          Array.from(body.rows)
            .map((row, index) => ({ row, index }))
            .toSorted((left, right) => {
              const leftText = left.row.cells[currentColumn]?.textContent.trim() || "";
              const rightText = right.row.cells[currentColumn]?.textContent.trim() || "";
              if (!leftText && rightText) return 1;
              if (leftText && !rightText) return -1;
              return collator.compare(leftText, rightText) * direction || left.index - right.index;
            })
            .forEach(({ row }) => body.append(row));
        });
      };

      header.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target?.closest("a, button, input, select, textarea, .markdown-column-resizer"))
          sort();
      });
      header.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        sort();
      });

      const resizer = document.createElement("span");
      resizer.className = "markdown-column-resizer";
      resizer.tabIndex = 0;
      resizer.setAttribute("role", "separator");
      resizer.setAttribute("aria-orientation", "vertical");
      resizer.setAttribute("aria-label", `Resize ${label || "table"} column`);
      resizer.setAttribute("aria-valuemin", String(minimumColumnWidth));
      resizer.setAttribute("aria-valuemax", "2000");
      resizer.setAttribute(
        "aria-valuenow",
        String(Math.round(header.getBoundingClientRect().width)),
      );
      header.append(resizer);
      resizer.addEventListener("click", (event) => event.stopPropagation());
      resizer.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        resizeColumn(table, currentColumn, event.key === "ArrowLeft" ? -10 : 10);
      });
      resizer.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        resizer.setPointerCapture(event.pointerId);
        document.body.classList.add("markdown-resizing-columns");
        let previousX = event.clientX;
        const move = (moveEvent: PointerEvent) => {
          resizeColumn(table, currentColumn, moveEvent.clientX - previousX);
          previousX = moveEvent.clientX;
        };
        const finish = () => {
          document.body.classList.remove("markdown-resizing-columns");
          resizer.removeEventListener("pointermove", move);
          resizer.removeEventListener("pointerup", finish);
          resizer.removeEventListener("pointercancel", finish);
        };
        resizer.addEventListener("pointermove", move);
        resizer.addEventListener("pointerup", finish);
        resizer.addEventListener("pointercancel", finish);
      });
    });
  });
}

const mermaidIcons = {
  check: [
    "M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 0 1 1.06-1.06L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z",
  ],
  close: [
    "M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.75.75 0 0 1 1.06 1.06L9.06 8l3.22 3.22a.75.75 0 0 1-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 0 1-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z",
  ],
  code: [
    "M5.72 3.22a.75.75 0 0 1 1.06 1.06L3.06 8l3.72 3.72a.75.75 0 1 1-1.06 1.06L1.47 8.53a.75.75 0 0 1 0-1.06l4.25-4.25Zm4.56 0 4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 1 1-1.06-1.06L12.94 8 9.22 4.28a.75.75 0 0 1 1.06-1.06Z",
  ],
  copy: [
    "M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25v-7.5Z",
    "M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25v-7.5Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25h-7.5Z",
  ],
  expand: [
    "M3.72 3.72a.75.75 0 0 1 1.06 1.06L2.56 7h10.88l-2.22-2.22a.75.75 0 0 1 1.06-1.06l3.5 3.5a.75.75 0 0 1 0 1.06l-3.5 3.5a.75.75 0 0 1-1.06-1.06l2.22-2.22H2.56l2.22 2.22a.75.75 0 0 1-1.06 1.06l-3.5-3.5a.75.75 0 0 1 0-1.06l3.5-3.5Z",
  ],
  reset: [
    "M1.705 8.005a.75.75 0 0 1 .834.656 5.5 5.5 0 0 0 9.592 2.97l-1.204-1.204A.25.25 0 0 1 11.104 10h3.646a.25.25 0 0 1 .25.25v3.646a.25.25 0 0 1-.427.177l-1.38-1.38A7.002 7.002 0 0 1 1.05 8.84a.75.75 0 0 1 .656-.834ZM8 2.5a5.487 5.487 0 0 0-4.131 1.869l1.204 1.204A.25.25 0 0 1 4.896 6H1.25A.25.25 0 0 1 1 5.75V2.104a.25.25 0 0 1 .427-.177l1.38 1.38A7.002 7.002 0 0 1 14.95 7.16a.75.75 0 0 1-1.49.178A5.5 5.5 0 0 0 8 2.5Z",
  ],
  zoomIn: [
    "M3.75 7.5a.75.75 0 0 1 .75-.75h2.25V4.5a.75.75 0 0 1 1.5 0v2.25h2.25a.75.75 0 0 1 0 1.5H8.25v2.25a.75.75 0 0 1-1.5 0V8.25H4.5a.75.75 0 0 1-.75-.75Z",
    "M7.5 0a7.5 7.5 0 0 1 5.807 12.247l2.473 2.473a.75.75 0 0 1-1.06 1.06l-2.473-2.473A7.5 7.5 0 1 1 7.5 0Zm-6 7.5a6 6 0 1 0 12 0 6 6 0 0 0-12 0Z",
  ],
  zoomOut: [
    "M4.5 6.75h6a.75.75 0 0 1 0 1.5h-6a.75.75 0 0 1 0-1.5Z",
    "M0 7.5a7.5 7.5 0 1 1 13.307 4.747l2.473 2.473a.75.75 0 0 1-1.06 1.06l-2.473-2.473A7.5 7.5 0 0 1 0 7.5Zm7.5-6a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z",
  ],
};

function makeIcon(paths: readonly string[]): SVGSVGElement {
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("viewBox", "0 0 16 16");
  paths.forEach((pathData) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathData);
    icon.append(path);
  });
  return icon;
}

function makeMermaidControl(
  label: string,
  className: string,
  icon: readonly string[],
): HTMLButtonElement {
  const control = document.createElement("button");
  control.type = "button";
  control.className = `markdown-mermaid-control ${className}`;
  control.setAttribute("aria-label", label);
  control.title = label;
  control.append(makeIcon(icon));
  return control;
}

type MermaidGraph = {
  nodes: Map<Element, string>;
  elements: Map<string, Element[]>;
  edges: Array<{ start: string; end: string; elements: Element[] }>;
};

async function buildMermaidGraph(svg: SVGSVGElement, sourceText: string): Promise<MermaidGraph> {
  const graph: MermaidGraph = { nodes: new Map(), elements: new Map(), edges: [] };
  const addNode = (id: string, element: Element) => {
    element.setAttribute("data-mermaid-node", "");
    graph.nodes.set(element, id);
    graph.elements.set(id, [...(graph.elements.get(id) ?? []), element]);
  };
  const addEdge = (start: string, end: string, elements: Element[]) => {
    elements.forEach((element) => element.setAttribute("data-mermaid-edge", ""));
    graph.edges.push({ start, end, elements });
  };

  if (svg.getAttribute("aria-roledescription") === "sequence") {
    svg
      .querySelectorAll<SVGElement>('[data-et="participant"][data-id]')
      .forEach((element) => addNode(element.dataset.id ?? "", element));
    svg.querySelectorAll("rect.actor-bottom[name]").forEach((element) => {
      if (element.parentElement) addNode(element.getAttribute("name") ?? "", element.parentElement);
    });
    svg
      .querySelectorAll<SVGElement>('[data-et="message"][data-from][data-to]')
      .forEach((element) =>
        addEdge(element.dataset.from ?? "", element.dataset.to ?? "", [element]),
      );
    return graph;
  }

  type LayoutItem = { id?: string; start?: string; end?: string };
  let layout: { nodes?: LayoutItem[]; edges?: LayoutItem[] } | undefined;
  try {
    const { db } = await mermaid.mermaidAPI.getDiagramFromText(sourceText);
    if (!hasLayout(db)) return graph;
    const value: unknown = db.getData();
    if (!isRecord(value)) return graph;
    const items = (list: unknown): LayoutItem[] =>
      Array.isArray(list)
        ? list.filter(
            (item: unknown): item is LayoutItem =>
              isRecord(item) &&
              ["id", "start", "end"].every(
                (key) => item[key] === undefined || typeof item[key] === "string",
              ),
          )
        : [];
    layout = { nodes: items(value.nodes), edges: items(value.edges) };
  } catch {
    return graph;
  }
  if (!layout?.edges?.length) return graph;

  const ids = new Set(
    [
      ...(layout.nodes ?? []).map(({ id }) => id),
      ...layout.edges.flatMap(({ start, end }) => [start, end]),
    ].filter((id): id is string => !!id),
  );
  const prefix = `${svg.id}-`;
  svg.querySelectorAll("g.node[id], g.cluster[id]").forEach((element) => {
    const domId = element.id.startsWith(prefix) ? element.id.slice(prefix.length) : element.id;
    const id = ids.has(domId) ? domId : domId.match(/^[^-]+-(.+)-\d+$/)?.[1];
    if (id && ids.has(id)) addNode(id, element);
  });

  const edgeElements = new Map<string, Element[]>();
  svg
    .querySelectorAll<SVGElement>("[data-edge][data-id], .edgeLabel [data-id]")
    .forEach((element) => {
      const id = element.dataset.id ?? "";
      const target = element.closest(".edgeLabel") ?? element;
      edgeElements.set(id, [...(edgeElements.get(id) ?? []), target]);
    });
  layout.edges.forEach(({ id, start, end }) => {
    if (id && start && end) addEdge(start, end, edgeElements.get(id) ?? []);
  });
  return graph;
}

function selectMermaidNode(svg: SVGSVGElement, graph: MermaidGraph, id: string | null) {
  svg
    .querySelectorAll<SVGElement>("[data-mermaid-highlight]")
    .forEach((element) => delete element.dataset.mermaidHighlight);
  if (id === null) {
    delete svg.dataset.mermaidSelection;
    return;
  }
  svg.dataset.mermaidSelection = id;
  const mark = (elements: Element[] | undefined, highlight: string) =>
    elements?.forEach((element) => {
      if (element instanceof SVGElement && !element.dataset.mermaidHighlight)
        element.dataset.mermaidHighlight = highlight;
    });
  mark(graph.elements.get(id), "selected");
  graph.edges.forEach(({ start, end, elements }) => {
    if (start !== id && end !== id) return;
    mark(elements, "edge");
    mark(graph.elements.get(start === id ? end : start), "neighbor");
  });
}

async function renderMermaidDiagrams(generation: number) {
  const sources = Array.from(
    contentEl.querySelectorAll<HTMLElement>("pre > code.language-mermaid"),
  );
  for (const code of sources) {
    if (generation !== renderGeneration || !code.isConnected) return;
    const source = code.parentElement;
    if (!source) continue;
    const sourceText = code.textContent;
    try {
      const id = `notae-mermaid-${++mermaidSequence}`;
      const { svg, bindFunctions } = await mermaid.render(id, sourceText);
      if (generation !== renderGeneration || !source.isConnected) return;

      const diagram = document.createElement("div");
      diagram.className = "markdown-mermaid";
      diagram.setAttribute("role", "region");
      diagram.setAttribute("aria-label", "Mermaid diagram");
      const viewport = document.createElement("div");
      viewport.className = "markdown-mermaid-viewport";
      viewport.innerHTML = svg;
      const renderedSvg = viewport.querySelector<SVGSVGElement>("svg");
      if (!renderedSvg) throw new Error("Mermaid did not return an SVG");
      const naturalWidth =
        parseFloat(renderedSvg.style.maxWidth) || renderedSvg.viewBox.baseVal?.width;
      if (naturalWidth) diagram.style.setProperty("--diagram-natural-width", `${naturalWidth}px`);
      const view = { scale: 1, x: 0, y: 0 };
      const updateView = () => {
        renderedSvg.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
      };
      const resetView = () => Object.assign(view, { scale: 1, x: 0, y: 0 });
      const graph = await buildMermaidGraph(renderedSvg, sourceText);
      if (generation !== renderGeneration || !source.isConnected) return;

      const selectAt = (target: EventTarget | null) => {
        let element = target instanceof Element ? target : null;
        let nodeId: string | null = null;
        while (element && element !== renderedSvg && nodeId === null) {
          nodeId = graph.nodes.get(element) ?? null;
          element = element.parentElement;
        }
        if (nodeId === renderedSvg.dataset.mermaidSelection) nodeId = null;
        selectMermaidNode(renderedSvg, graph, nodeId);
      };

      viewport.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        viewport.setPointerCapture(event.pointerId);
        viewport.dataset.panning = "";
        const origin = { x: event.clientX - view.x, y: event.clientY - view.y };
        const pressedTarget = event.target;
        let dragged = false;
        const move = (moveEvent: PointerEvent) => {
          view.x = moveEvent.clientX - origin.x;
          view.y = moveEvent.clientY - origin.y;
          dragged ||=
            Math.hypot(moveEvent.clientX - event.clientX, moveEvent.clientY - event.clientY) > 3;
          updateView();
        };
        const finish = (finishEvent: PointerEvent) => {
          if (finishEvent.type === "pointerup" && !dragged) selectAt(pressedTarget);
          delete viewport.dataset.panning;
          viewport.removeEventListener("pointermove", move);
          viewport.removeEventListener("pointerup", finish);
          viewport.removeEventListener("pointercancel", finish);
        };
        viewport.addEventListener("pointermove", move);
        viewport.addEventListener("pointerup", finish);
        viewport.addEventListener("pointercancel", finish);
      });

      const navigation = document.createElement("nav");
      navigation.className = "markdown-mermaid-navigation";
      navigation.setAttribute("aria-label", "Diagram navigation");
      const navigationControls: Array<[string, string, readonly string[], () => void]> = [
        [
          "Zoom in",
          "zoom-in",
          mermaidIcons.zoomIn,
          () => {
            view.scale = Math.min(5, +(view.scale + 0.1).toFixed(1));
          },
        ],
        [
          "Zoom out",
          "zoom-out",
          mermaidIcons.zoomOut,
          () => {
            view.scale = Math.max(0.2, +(view.scale - 0.1).toFixed(1));
          },
        ],
        ["Reset view", "reset", mermaidIcons.reset, resetView],
      ];
      navigationControls.forEach(([label, className, icon, action]) => {
        const control = makeMermaidControl(label, `markdown-mermaid-${className}`, icon);
        control.addEventListener("click", () => {
          action();
          updateView();
        });
        navigation.append(control);
      });

      const expand = makeMermaidControl(
        "Open expanded view",
        "markdown-mermaid-expand",
        mermaidIcons.expand,
      );
      expand.setAttribute("aria-haspopup", "dialog");
      const toggleSource = makeMermaidControl(
        "Show Mermaid code",
        "markdown-mermaid-toggle-source",
        mermaidIcons.code,
      );
      toggleSource.setAttribute("aria-pressed", "false");
      const copy = makeMermaidControl(
        "Copy Mermaid code",
        "markdown-mermaid-copy",
        mermaidIcons.copy,
      );

      source.classList.add("markdown-mermaid-source");
      source.hidden = true;
      toggleSource.addEventListener("click", () => {
        const showSource = toggleSource.getAttribute("aria-pressed") === "false";
        toggleSource.setAttribute("aria-pressed", String(showSource));
        toggleSource.setAttribute(
          "aria-label",
          showSource ? "Show Mermaid diagram" : "Show Mermaid code",
        );
        toggleSource.title = showSource ? "Show Mermaid diagram" : "Show Mermaid code";
        viewport.hidden = showSource;
        source.hidden = !showSource;
      });
      copy.addEventListener("click", () => void copyDiagramCode());
      async function copyDiagramCode() {
        const copied = await copyText(sourceText);
        copy.dataset.state = copied ? "copied" : "failed";
        copy.setAttribute(
          "aria-label",
          copied ? "Copied Mermaid code" : "Could not copy Mermaid code",
        );
        if (copied) copy.replaceChildren(makeIcon(mermaidIcons.check));
        window.setTimeout(() => {
          delete copy.dataset.state;
          copy.setAttribute("aria-label", "Copy Mermaid code");
          copy.replaceChildren(makeIcon(mermaidIcons.copy));
        }, 1500);
      }

      const dialog = document.createElement("dialog");
      dialog.className = "markdown-mermaid-dialog";
      dialog.setAttribute("aria-label", "Expanded Mermaid diagram");
      const close = makeMermaidControl(
        "Close expanded view",
        "markdown-mermaid-dialog-close",
        mermaidIcons.close,
      );
      let marker: Comment | null = null;
      expand.addEventListener("click", () => {
        marker = document.createComment("Mermaid diagram position");
        diagram.before(marker);
        actions.append(close);
        dialog.append(diagram);
        document.body.append(dialog);
        dialog.showModal();
        close.focus();
      });
      close.addEventListener("click", () => dialog.close());
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
      });
      dialog.addEventListener("close", () => {
        close.remove();
        resetView();
        updateView();
        if (marker?.isConnected) marker.replaceWith(diagram);
        dialog.remove();
      });
      viewport.addEventListener(
        "wheel",
        (event) => {
          if (!dialog.open) return;
          event.preventDefault();
          view.scale = Math.min(
            5,
            Math.max(0.2, +(view.scale + (event.deltaY < 0 ? 0.1 : -0.1)).toFixed(1)),
          );
          updateView();
        },
        { passive: false },
      );

      const actions = document.createElement("div");
      actions.className = "markdown-mermaid-actions";
      actions.append(navigation, expand, toggleSource, copy);
      source.replaceWith(diagram);
      diagram.append(actions, viewport, source);
      trackWideBlocks();
      if (typeof bindFunctions === "function") bindFunctions(diagram);
    } catch (error) {
      source.classList.add("markdown-mermaid-error");
      const message = error instanceof Error ? error.message : String(error);
      source.title = `Could not render Mermaid diagram: ${message}`;
      console.error("Could not render Mermaid diagram", error);
    }
  }
}

function buildToc() {
  const tocHandle = mustElement("#toc-resize-handle", HTMLElement);
  tocHeadings = Array.from(
    contentEl.querySelectorAll<HTMLHeadingElement>("h1, h2, h3, h4, h5, h6"),
  );
  if (tocHeadings.length <= 1) {
    tocEl.classList.add("hidden");
    tocHandle.classList.add("hidden");
    treeEl.style.flex = "";
    treeEl.style.height = "";
    tocListEl.replaceChildren();
    return;
  }

  tocEl.classList.remove("hidden");
  tocHandle.classList.remove("hidden");
  const topLevel = Math.min(...tocHeadings.map((heading) => Number(heading.tagName.slice(1))));
  const fragment = document.createDocumentFragment();
  tocHeadings.forEach((heading, index) => {
    const link = document.createElement("a");
    link.href = `/${encodePath(currentPath)}#${encodeURIComponent(heading.id)}`;
    link.dataset.index = String(index);
    link.dataset.level = String(Math.min(Number(heading.tagName.slice(1)) - topLevel, 5));
    link.title = heading.textContent.trim();
    link.textContent = heading.textContent.trim();
    fragment.append(link);
  });
  tocListEl.replaceChildren(fragment);
  scheduleTocUpdate();
}

function flashHeading(heading: HTMLElement) {
  contentEl.querySelectorAll(".markdown-heading-flash").forEach((other) => {
    other.classList.remove("markdown-heading-flash", "markdown-heading-fading");
  });
  heading.classList.add("markdown-heading-flash");
  requestAnimationFrame(() =>
    requestAnimationFrame(() => heading.classList.add("markdown-heading-fading")),
  );
  window.setTimeout(
    () => heading.classList.remove("markdown-heading-flash", "markdown-heading-fading"),
    1350,
  );
}

function jumpToHeading(heading: HTMLElement, smooth = true) {
  const targetTop = narrowLayout.matches
    ? heading.getBoundingClientRect().top + window.scrollY - 16
    : heading.getBoundingClientRect().top -
      viewerEl.getBoundingClientRect().top +
      viewerEl.scrollTop -
      16;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  (narrowLayout.matches ? window : viewerEl).scrollTo({
    top: targetTop,
    behavior: smooth && !reduceMotion ? "smooth" : "auto",
  });
  flashHeading(heading);
}

function jumpToHash(hash: string, smooth = true) {
  let id: string;
  try {
    id = decodeURIComponent(hash.replace(/^#/, ""));
  } catch {
    id = hash.replace(/^#/, "");
  }
  const target = Array.from(contentEl.querySelectorAll<HTMLElement>("[id]")).find(
    (element) => element.id === id,
  );
  if (target) jumpToHeading(target, smooth);
}

function updateTocState() {
  const links = Array.from(tocListEl.querySelectorAll<HTMLAnchorElement>("a[data-index]"));
  if (!links.length) return;
  const viewerBox = narrowLayout.matches
    ? { top: 0, bottom: window.innerHeight }
    : viewerEl.getBoundingClientRect();
  let activeIndex = 0;
  tocHeadings.forEach((heading, index) => {
    const box = heading.getBoundingClientRect();
    links[index]?.classList.toggle(
      "visible",
      box.bottom > viewerBox.top && box.top < viewerBox.bottom,
    );
    if (box.top <= viewerBox.top + 32) activeIndex = index;
  });
  links.forEach((link, index) => {
    const active = index === activeIndex;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  });

  const activeLink = links[activeIndex];
  if (!activeLink) return;
  const linkBox = activeLink.getBoundingClientRect();
  const listBox = tocListEl.getBoundingClientRect();
  if (linkBox.top < listBox.top) tocListEl.scrollTop -= listBox.top - linkBox.top;
  else if (linkBox.bottom > listBox.bottom) tocListEl.scrollTop += linkBox.bottom - listBox.bottom;
}

function scheduleTocUpdate() {
  if (tocUpdateScheduled) return;
  tocUpdateScheduled = true;
  requestAnimationFrame(() => {
    tocUpdateScheduled = false;
    updateTocState();
  });
}

treeEl.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const directory = target?.closest<HTMLButtonElement>("button[data-dir]");
  if (directory) {
    if (currentQuery) return;
    const path = directory.dataset.dir;
    if (!path) return;
    if (collapsedDirectories.has(path)) collapsedDirectories.delete(path);
    else collapsedDirectories.add(path);
    saveCollapsedDirectories();
    renderTree();
    return;
  }

  const button = target?.closest<HTMLButtonElement>("button[data-file]");
  const path = button?.dataset.file;
  if (path) void openFile(path);
});

contentEl.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const link = target?.closest<HTMLAnchorElement>("a[data-document-path], a[data-document-hash]");
  if (
    !link ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  if (link.dataset.documentPath) {
    void openFile(link.dataset.documentPath, { hash: link.dataset.documentHash });
    return;
  }
  window.history.replaceState(
    { path: currentPath },
    "",
    `/${encodePath(currentPath)}${link.dataset.documentHash}`,
  );
  if (link.dataset.documentHash) jumpToHash(link.dataset.documentHash);
});

tocListEl.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const link = target?.closest<HTMLAnchorElement>("a[data-index]");
  if (!link) return;
  event.preventDefault();
  const heading = tocHeadings[Number(link.dataset.index)];
  if (!heading) return;
  window.history.replaceState(
    { path: currentPath },
    "",
    `/${encodePath(currentPath)}#${encodeURIComponent(heading.id)}`,
  );
  jumpToHeading(heading);
});

searchInput.addEventListener(
  "input",
  debounce(async () => {
    currentQuery = searchInput.value.trim();
    try {
      await runSearch(currentQuery);
      if (currentPath) {
        clearHighlights(contentEl);
        if (currentQuery) highlightText(contentEl, currentQuery);
      }
    } catch {
      statusEl.textContent = "Search failed.";
    }
  }, 200),
);

window.addEventListener("popstate", (event) => {
  const state: unknown = event.state;
  const path =
    isRecord(state) && typeof state.path === "string" && state.path ? state.path : getPathFromUrl();
  if (path && path !== currentPath)
    void openFile(path, { updateUrl: false, hash: window.location.hash });
  else if (window.location.hash) jumpToHash(window.location.hash, false);
});

viewerEl.addEventListener("scroll", scheduleTocUpdate, { passive: true });
window.addEventListener("scroll", scheduleTocUpdate, { passive: true });
window.addEventListener("resize", scheduleTocUpdate, { passive: true });

type ResizerOptions = {
  axis: "x" | "y";
  cursor: string;
  onDelta: (delta: number, event: PointerEvent | KeyboardEvent) => void;
};

function installResizer(handle: HTMLElement, options: ResizerOptions) {
  const { axis, onDelta, cursor } = options;
  let previous = 0;
  const coordinate = (event: PointerEvent) => (axis === "x" ? event.clientX : event.clientY);
  const finish = () => {
    handle.classList.remove("active");
    document.body.classList.remove("app-resizing");
    document.body.style.removeProperty("--resize-cursor");
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", finish);
    handle.removeEventListener("pointercancel", finish);
  };
  const move = (event: PointerEvent) => {
    const next = coordinate(event);
    onDelta(next - previous, event);
    previous = next;
  };
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    previous = coordinate(event);
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("active");
    document.body.classList.add("app-resizing");
    document.body.style.setProperty("--resize-cursor", cursor);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  });
  handle.addEventListener("keydown", (event) => {
    const keys = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    onDelta(event.key === keys[0] ? -10 : 10, event);
  });
}

const sidebarEl = mustElement("#sidebar", HTMLElement);
const sidebarToggle = mustElement("#sidebar-toggle", HTMLButtonElement);

function setSidebarHidden(hidden: boolean) {
  mustElement(".app", HTMLElement).classList.toggle("sidebar-hidden", hidden);
  const label = hidden ? "Show sidebar" : "Hide sidebar";
  sidebarToggle.setAttribute("aria-expanded", String(!hidden));
  sidebarToggle.setAttribute("aria-label", label);
  sidebarToggle.title = label;
}

try {
  setSidebarHidden(localStorage.getItem(sidebarHiddenStorageKey) === "true");
} catch {
  // The sidebar starts visible when storage is unavailable.
}
sidebarToggle.addEventListener("click", () => {
  const hidden = sidebarToggle.getAttribute("aria-expanded") === "true";
  setSidebarHidden(hidden);
  try {
    localStorage.setItem(sidebarHiddenStorageKey, String(hidden));
  } catch {
    // Hiding still works for the current page when storage is unavailable.
  }
});

const sidebarResizeHandle = mustElement("#resize-handle", HTMLElement);
const tocResizeHandle = mustElement("#toc-resize-handle", HTMLElement);
installResizer(sidebarResizeHandle, {
  axis: "x",
  cursor: "col-resize",
  onDelta(delta) {
    const width = Math.min(
      Math.max(sidebarEl.getBoundingClientRect().width + delta, 180),
      window.innerWidth * 0.5,
    );
    sidebarEl.style.width = `${width}px`;
    sidebarResizeHandle.setAttribute("aria-valuenow", String(Math.round(width)));
  },
});

installResizer(tocResizeHandle, {
  axis: "y",
  cursor: "row-resize",
  onDelta(delta) {
    const sidebarBox = sidebarEl.getBoundingClientRect();
    const currentHeight = treeEl.getBoundingClientRect().height;
    const searchHeight = mustElement("#sidebar .search", HTMLElement).offsetHeight;
    const available = sidebarBox.height - searchHeight - 17;
    treeEl.style.flex = "none";
    const height = Math.min(Math.max(currentHeight + delta, 60), available - 60);
    treeEl.style.height = `${height}px`;
    tocEl.style.flex = "1";
    tocResizeHandle.setAttribute("aria-valuenow", String(Math.round(height)));
  },
});

fetchTree({ openInitial: true }).catch((error) => {
  statusEl.textContent = error instanceof Error ? error.message : "Failed to load Markdown tree.";
});

const treeEvents = new EventSource("/api/tree-events");
treeEvents.addEventListener("tree", () => {
  void fetchTree().catch(() => {
    statusEl.textContent = "Could not refresh Markdown tree.";
  });
});
