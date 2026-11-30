import { useCallback, useEffect, useRef, useState } from 'react'
import type { BookStatus, BookSummary, ImportOutcome, LibrarySort, Tag } from '@shared/types'
import { isBookFile } from '@shared/types'
import { readableError } from '@shared/errors'
import { BookGrid } from '../features/library/BookGrid'
import { BookList } from '../features/library/BookList'
import { EmptyShelf } from '../features/library/EmptyShelf'
import { LibraryTitlebarTools } from '../features/library/LibraryTitlebarTools'
import { LibraryToolbar } from '../features/library/LibraryToolbar'
import { TagPicker } from '../features/library/TagPicker'
import { Modal } from '../shell/Modal'
import {
  filterBooks,
  importedBookIds,
  parseView,
  progressText,
  SHELF_PAGE_SIZE,
  shelfPageCount,
  sliceShelfPage,
  sortBooks,
  statusLabel,
  type LibraryView
} from '../features/library/shelf'
import { useImport } from '../features/library/useImport'

export function LibraryPage({
  onOpen,
  tags,
  tagFilter,
  tagRevision,
  statusFilter,
  onLibraryChanged,
  query,
  onQuery,
  onSearchBody,
  onEscapeSearch
}: {
  onOpen: (id: string) => void
  tags: Tag[]
  tagFilter: number | null
  /** 侧栏里增删改标签后递增：书卡上的 tag chip 与筛选结果要跟着重取 */
  tagRevision: number
  statusFilter: BookStatus | null
  onLibraryChanged: () => Promise<void>
  /** 书名筛选与正文搜索共用输入；状态在 App，进阅读后回来不丢 */
  query: string
  onQuery: (value: string) => void
  onSearchBody: () => void
  onEscapeSearch: () => void
}) {
  const [books, setBooks] = useState<BookSummary[] | null>(null)
  const [view, setView] = useState<LibraryView>('grid')
  const [sort, setSort] = useState<LibrarySort>('recent')
  const [dropping, setDropping] = useState(false)
  /**
   * 只记 id，不记那本书本身：指派之后要重新拉列表，记对象的话拿到的还是旧快照，
   * 复选框会在改完之后弹回原状。数组同时覆盖「单本指派」与「导入后逐本打标签」。
   */
  const [taggingIds, setTaggingIds] = useState<string[] | null>(null)
  /** 批量打标签时当前进行到第几本；单本指派恒为 0 */
  const [taggingIndex, setTaggingIndex] = useState(0)
  /** 网格当前页，0-based。列表模式不分页，切回网格时沿用这一页 */
  const [page, setPage] = useState(0)
  /** 一页放几本：由书架实际版式量出来，首屏量到之前先用兜底值 */
  const [gridPageSize, setGridPageSize] = useState(SHELF_PAGE_SIZE)
  const shelfRef = useRef<HTMLDivElement | null>(null)
  const dragDepth = useRef(0)

  // 拉全量、本地筛标签：导入后要按 id 找回新书并弹出打标签框，
  // 若这里按标签筛选取列表，新书不在结果里就找不到了。
  const refresh = useCallback(async () => {
    setBooks(await window.api.library.list())
  }, [])

  /** 书库变化后要刷新两处：列表（这里）、侧栏标签计数与书库汇总（在 App 里） */
  const refreshAll = useCallback(async () => {
    await refresh()
    await onLibraryChanged()
  }, [refresh, onLibraryChanged])

  const { progress, busy, notice, setNotice, run } = useImport(refreshAll)

  useEffect(() => {
    void refresh()
  }, [refresh, tagRevision])

  useEffect(() => {
    void window.api.settings.getAll().then((all) => {
      setView(parseView(all['library.view']))
    })
  }, [])

  // 切换标签或状态筛选相当于换了个上下文，指派模态框跟着收起，避免停在旧上下文里
  useEffect(() => {
    setTaggingIds(null)
    setTaggingIndex(0)
  }, [tagFilter, statusFilter])

  // 筛选、搜索、排序或视图一变，结果集就是新的：停在第 5 页看它没有意义
  useEffect(() => {
    setPage(0)
  }, [query, sort, tagFilter, statusFilter, view])

  // 翻页后书架区要回到顶部，否则第二页是从上一页留下的滚动位置开始
  useEffect(() => {
    shelfRef.current?.scrollTo({ top: 0 })
  }, [page])

  /*
   * 每页本数按当前版式算：列数取 CSS 实际排出的轨道数，行数按书架可视高度折算。
   * 侧栏拖宽、窗口缩放、换视图都会改变可用面积，所以监听书架尺寸，而不是挂载时算一次。
   *
   * 分页条只在页数 > 1 时出现，会占掉底部一条高度，但它让每页更少、页数更多，
   * 不会反过来把分页条再收起来，因此量两次就收敛，不会反复抖。
   */
  useEffect(() => {
    const shelf = shelfRef.current
    if (!shelf) return

    function measure(): void {
      if (!shelf) return
      const grid = shelf.querySelector<HTMLElement>('.book-grid')
      if (!grid) return
      const gridStyle = getComputedStyle(grid)
      const columns = gridStyle.gridTemplateColumns.split(' ').filter(Boolean).length
      const rowGap = Number.parseFloat(gridStyle.rowGap) || 0
      const cellHeight = grid.querySelector<HTMLElement>('.book-grid__cell')?.offsetHeight ?? 0
      const shelfStyle = getComputedStyle(shelf)
      const innerHeight =
        shelf.clientHeight -
        (Number.parseFloat(shelfStyle.paddingTop) || 0) -
        (Number.parseFloat(shelfStyle.paddingBottom) || 0)
      const rows = cellHeight > 0 ? Math.floor((innerHeight + rowGap) / (cellHeight + rowGap)) : 1
      // 末尾那个拖放占位格也占一席：不预留的话，整页排满时它会被挤到下一行，
      // 每个满页都多出一行并顶出滚动条。
      setGridPageSize(Math.max(1, columns * rows - 1))
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(shelf)
    return () => observer.disconnect()
  }, [view, books, query, tagFilter, statusFilter])

  /*
   * 必须挡住窗口级的 dragover / drop 默认行为：不挡的话，文件掉进窗口时
   * Chromium 会直接导航到 file://，整个应用界面被替换成那张文件列表。
   */
  useEffect(() => {
    const block = (event: DragEvent): void => event.preventDefault()
    window.addEventListener('dragover', block)
    window.addEventListener('drop', block)
    return () => {
      window.removeEventListener('dragover', block)
      window.removeEventListener('drop', block)
    }
  }, [])

  function pickView(next: LibraryView): void {
    setView(next)
    void window.api.settings.set('library.view', next)
  }

  /** 导入完成后把新书逐本交给打标签模态框；全是重复导入时什么都不弹 */
  function openTaggingForImport(outcomes: ImportOutcome[] | null): void {
    const ids = importedBookIds(outcomes ?? [])
    if (ids.length > 0) {
      setTaggingIndex(0)
      setTaggingIds(ids)
    }
  }

  function openTaggingForBook(id: string): void {
    setTaggingIndex(0)
    setTaggingIds([id])
  }

  function closeTagging(): void {
    setTaggingIds(null)
    setTaggingIndex(0)
  }

  /** 逐本打标签：当前这本处理完就下一本，最后一本点「完成」收工 */
  function nextTaggingBook(): void {
    if (taggingIds && taggingIndex + 1 >= taggingIds.length) {
      closeTagging()
      return
    }
    setTaggingIndex((index) => index + 1)
  }

  /** 置顶上限由主进程判定；超过时把原因显示在状态行，而不是静默失败 */
  async function togglePin(book: BookSummary): Promise<void> {
    setNotice(null)
    try {
      await window.api.library.setPinned(book.id, book.pinnedAt === null)
      await refreshAll()
    } catch (error) {
      setNotice(readableError(error, '置顶没有成功'))
    }
  }

  /** 取消在读：主进程把状态改回未开始并清掉进度；侧栏计数与列表一起刷新 */
  async function markUnread(book: BookSummary): Promise<void> {
    setNotice(null)
    try {
      await window.api.library.markUnread(book.id)
      await refreshAll()
    } catch (error) {
      setNotice(readableError(error, '没有取消掉在读标记'))
    }
  }

  function onPick(): void {
    void run(() => window.api.library.pickAndImport()).then(openTaggingForImport)
  }

  function onPickFolder(): void {
    void run(() => window.api.library.pickFolder()).then(openTaggingForImport)
  }

  async function onDrop(event: React.DragEvent<HTMLDivElement>): Promise<void> {
    event.preventDefault()
    dragDepth.current = 0
    setDropping(false)

    const paths = Array.from(event.dataTransfer.files)
      .map((file) => window.api.library.pathForFile(file))
      .filter((path) => isBookFile(path))

    if (paths.length === 0) {
      setNotice(
        '拖进来的文件里没有可导入的电子书或漫画（EPUB / PDF / TXT / MOBI / AZW3 / FB2 / HTMLZ / CBZ / CBR）'
      )
      return
    }
    openTaggingForImport(await run(() => window.api.library.importPaths(paths)))
  }

  if (!books) return <div className="page-placeholder">加载中…</div>

  const trimmed = query.trim()
  const tagged =
    tagFilter === null
      ? books
      : books.filter((book) => book.tags.some((tag) => tag.id === tagFilter))
  const visible = sortBooks(filterBooks(tagged, { status: statusFilter, query }), sort)
  const gridPages = shelfPageCount(visible.length, gridPageSize)
  // 删书或缩窗口会让总页数变少：越界时夹到最后一页，而不是再写一次 state 多渲染一轮
  const gridPage = Math.min(page, gridPages - 1)
  const gridBooks = sliceShelfPage(visible, gridPage, gridPageSize)
  const title =
    statusFilter !== null
      ? statusLabel(statusFilter)
      : tagFilter !== null
        ? (tags.find((tag) => tag.id === tagFilter)?.name ?? '全部书籍')
        : '全部书籍'
  const pristine =
    books.length === 0 && statusFilter === null && tagFilter === null && trimmed === ''
  // 每轮刷新都从列表里现取，指派完 chip 与复选框一起变。逐本打标签时只取当前这一本。
  const taggingQueue = (taggingIds ?? [])
    .map((id) => books.find((book) => book.id === id))
    .filter((book): book is BookSummary => book !== undefined)
  const taggingBook = taggingQueue[taggingIndex] ?? null
  const taggingTotal = taggingQueue.length

  return (
    <div
      className={`library${dropping ? ' library--dropping' : ''}`}
      onDragEnter={(event) => {
        event.preventDefault()
        dragDepth.current += 1
        setDropping(true)
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => {
        // dragleave 会在子元素之间来回冒泡，靠计数判断是不是真的离开了这一页
        dragDepth.current -= 1
        if (dragDepth.current <= 0) setDropping(false)
      }}
      onDrop={(event) => void onDrop(event)}
    >
      <LibraryTitlebarTools
        query={query}
        onQuery={onQuery}
        onSearchBody={onSearchBody}
        onEscape={onEscapeSearch}
        busy={busy}
        onPick={onPick}
      />

      <LibraryToolbar
        title={title}
        count={visible.length}
        sort={sort}
        onSort={setSort}
        view={view}
        onView={pickView}
      />

      <div className="library__status" role="status">
        {progress && <span className="import__progress">{progressText(progress)}</span>}
        {notice && <span className="import__notice">{notice}</span>}
      </div>

      {taggingBook && (
        <Modal
          title={
            taggingTotal === 1
              ? `《${taggingBook.title}》的标签`
              : `给新书打标签（${taggingIndex + 1}/${taggingTotal}）`
          }
          onClose={closeTagging}
        >
          {taggingTotal > 1 && (
            <p className="tag-picker__hint">
              《{taggingBook.title}》 · 不勾选直接「下一本」即跳过
            </p>
          )}
          <TagPicker
            key={taggingBook.id}
            book={taggingBook}
            tags={tags}
            onChanged={refreshAll}
          />
          {/* 单本指派的改动是即时落库的，底部留一个明确的「完成」；逐本打标签时换成跳过/下一本 */}
          <div
            className={`tag-picker__actions${taggingTotal > 1 ? '' : ' tag-picker__actions--single'}`}
          >
            {taggingTotal > 1 ? (
              <>
                <button type="button" className="btn btn--quiet" onClick={closeTagging}>
                  全部跳过
                </button>
                <button type="button" className="btn btn--primary" onClick={nextTaggingBook}>
                  {taggingIndex + 1 >= taggingTotal ? '完成' : '下一本'}
                </button>
              </>
            ) : (
              <button type="button" className="btn btn--primary" onClick={closeTagging}>
                完成
              </button>
            )}
          </div>
        </Modal>
      )}

      <div className="library__shelf" ref={shelfRef}>
        {pristine ? (
          <EmptyShelf onPick={onPick} onPickFolder={onPickFolder} />
        ) : visible.length === 0 ? (
          <p className="library__empty">
            {trimmed !== '' ? `没有匹配「${trimmed}」的书。` : '这里还没有书。'}
          </p>
        ) : view === 'grid' ? (
          <BookGrid
            books={gridBooks}
            onOpen={onOpen}
            onRemove={(id) => void window.api.library.remove(id).then(refreshAll)}
            onTag={(book) => openTaggingForBook(book.id)}
            onTogglePin={(book) => void togglePin(book)}
            onMarkUnread={(book) => void markUnread(book)}
          />
        ) : (
          <BookList
            books={visible}
            onOpen={onOpen}
            onRemove={(id) => void window.api.library.remove(id).then(refreshAll)}
            onTag={(book) => openTaggingForBook(book.id)}
            onTogglePin={(book) => void togglePin(book)}
            onMarkUnread={(book) => void markUnread(book)}
          />
        )}
      </div>

      {view === 'grid' && gridPages > 1 && (
        <nav className="shelf-pager" aria-label="书架分页">
          <button
            type="button"
            className="act"
            disabled={gridPage <= 0}
            onClick={() => setPage(gridPage - 1)}
          >
            上一页
          </button>
          <span className="shelf-pager__count">
            第 {gridPage + 1} / {gridPages} 页
          </span>
          <button
            type="button"
            className="act"
            disabled={gridPage + 1 >= gridPages}
            onClick={() => setPage(gridPage + 1)}
          >
            下一页
          </button>
        </nav>
      )}

      {dropping && <div className="library__dropmask">松手即导入</div>}
    </div>
  )
}
