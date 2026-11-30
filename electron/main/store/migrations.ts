import type { Migration } from './migrate'
import { toIndexText, toSingleIndexText } from '../epub/bigram'

export const migrations: Migration[] = [
  {
    version: 1,
    up: (db) => {
      db.exec(`
        CREATE TABLE settings (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 2,
    up: (db) => {
      db.exec(`
        CREATE TABLE books (
          id             TEXT PRIMARY KEY,
          title          TEXT NOT NULL,
          author         TEXT,
          publisher      TEXT,
          language       TEXT,
          isbn           TEXT,
          cover_path     TEXT,
          file_path      TEXT NOT NULL,
          file_hash      TEXT NOT NULL UNIQUE,
          file_size      INTEGER NOT NULL,
          added_at       INTEGER NOT NULL,
          last_opened_at INTEGER,
          total_chars    INTEGER NOT NULL DEFAULT 0,
          chapter_count  INTEGER NOT NULL DEFAULT 0,
          status         TEXT NOT NULL DEFAULT 'unread'
        );
        CREATE INDEX idx_books_added ON books(added_at DESC);

        CREATE TABLE chapters (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id     TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          parent_id   INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
          order_index INTEGER,
          title       TEXT NOT NULL,
          href        TEXT NOT NULL,
          depth       INTEGER NOT NULL DEFAULT 0,
          char_start  INTEGER,
          char_end    INTEGER
        );
        CREATE INDEX idx_chapters_book ON chapters(book_id, order_index);

        CREATE TABLE chunks (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id     TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          chapter_id  INTEGER REFERENCES chapters(id) ON DELETE CASCADE,
          order_index INTEGER NOT NULL,
          text        TEXT NOT NULL,
          token_count INTEGER NOT NULL,
          embedding   BLOB,
          heading_path TEXT NOT NULL
        );
        CREATE INDEX idx_chunks_book ON chunks(book_id);
        CREATE INDEX idx_chunks_pending ON chunks(book_id) WHERE embedding IS NULL;

        -- 两列都存切分后的文本，检索走它，原文仍在 chunks.text：
        -- text_bigram 是二字滑窗（多字查询的相邻性靠它），text_single 是每个汉字一枚（单字查询靠它）
        CREATE VIRTUAL TABLE chunks_fts USING fts5(text_bigram, text_single, tokenize = 'unicode61');

        CREATE TABLE reading_progress (
          book_id    TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
          cfi        TEXT NOT NULL,
          chapter_id INTEGER,
          percent    REAL NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE highlights (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
          start_cfi  TEXT NOT NULL,
          end_cfi    TEXT NOT NULL,
          text       TEXT NOT NULL,
          note       TEXT,
          color      TEXT NOT NULL DEFAULT 'yellow',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX idx_highlights_book ON highlights(book_id, chapter_id);

        CREATE TABLE ai_results (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          task          TEXT NOT NULL,
          scope_key     TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          provider      TEXT NOT NULL,
          model         TEXT NOT NULL,
          payload       TEXT NOT NULL,
          input_tokens  INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          created_at    INTEGER NOT NULL,
          UNIQUE (book_id, task, scope_key, prompt_version, model)
        );

        CREATE TABLE ai_messages (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          chapter_id INTEGER,
          scope_key  TEXT NOT NULL,
          role       TEXT NOT NULL,
          content    TEXT NOT NULL,
          tokens     INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX idx_ai_messages_scope ON ai_messages(book_id, scope_key, created_at);

        CREATE TABLE tags (
          id    INTEGER PRIMARY KEY AUTOINCREMENT,
          name  TEXT NOT NULL UNIQUE,
          color TEXT NOT NULL DEFAULT 'yellow'
        );

        CREATE TABLE book_tags (
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (book_id, tag_id)
        );
      `)
    }
  },
  {
    version: 3,
    up: (db) => {
      // 回答里 [n] 的落库映射。历史读回来后上标仍可点回原文（旧行是 NULL，退化为普通文字）
      db.exec(`ALTER TABLE ai_messages ADD COLUMN citations TEXT;`)
    }
  },
  {
    version: 4,
    up: (db) => {
      /**
       * 索引原先只有 bigram 一列，单个汉字在旧库里永远查不到。
       *
       * 原始正文一直在 chunks.text 里，所以就地重切一遍即可 —— 不必让用户重新导入，也不碰模型。
       * FTS 是虚拟表，改不了列，只能删了重建再灌回去；整步在迁移事务里，中途失败会整体回滚。
       */
      db.exec('DROP TABLE IF EXISTS chunks_fts')
      db.exec(
        `CREATE VIRTUAL TABLE chunks_fts USING fts5(text_bigram, text_single, tokenize = 'unicode61')`
      )

      const rows = db.prepare('SELECT id, text FROM chunks').all() as { id: number; text: string }[]
      const insert = db.prepare(
        'INSERT INTO chunks_fts (rowid, text_bigram, text_single) VALUES (?, ?, ?)'
      )
      for (const row of rows) {
        insert.run(row.id, toIndexText(row.text), toSingleIndexText(row.text))
      }
    }
  },
  {
    version: 5,
    up: (db) => {
      /**
       * 书签与阅读时长。两张表互不依赖、都不需要重算已有数据（不像 v4 要就地重切），
       * 所以合并成一次迁移 —— 每次迁移都会占掉一个库备份轮转名额（见 db.ts 的 KEEP_BACKUPS）。
       *
       * 跨书搜索零 DDL：复用 chunks_fts 的两列索引，只去掉 book_id 过滤。
       */
      db.exec(`
        CREATE TABLE bookmarks (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          -- 与 highlights 同口径：书重导入导致章节被删时置空，书签本身保留
          chapter_id INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
          -- 跳回的唯一精确手段，与 reading_progress.cfi 同源
          cfi        TEXT NOT NULL,
          -- 加书签那一刻页首的一小段原文：既是列表的辨识文字，也是回跳兜底
          excerpt    TEXT NOT NULL DEFAULT '',
          label      TEXT,
          -- 与 saveProgress 同一口径的百分比，供列表显示「全书 37%」
          percent    REAL NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX idx_bookmarks_book ON bookmarks(book_id, created_at DESC);
        -- 书签语义是「标记这一页」，同一页两条没有意义（CFI 是文本路径，改字号后不变）
        CREATE UNIQUE INDEX idx_bookmarks_place ON bookmarks(book_id, cfi);

        -- 一天一行，本地日期串直接做主键：年历与「今日/近 7 天/累计」都只需按天聚合
        CREATE TABLE reading_time (
          day        TEXT PRIMARY KEY,
          seconds    INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
      `)
    }
  },
  {
    version: 6,
    up: (db) => {
      /**
       * 阅读模式：文字（分栏排版）还是漫画（整页图片）。
       * 旧库里的书全部是文字格式，默认值 'text' 正好，不需要回填。
       */
      db.exec(`ALTER TABLE books ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';`)
    }
  },
  {
    version: 7,
    up: (db) => {
      db.exec(`
        CREATE TABLE highlight_ai_notes (
          id           INTEGER PRIMARY KEY AUTOINCREMENT,
          highlight_id INTEGER NOT NULL REFERENCES highlights(id) ON DELETE CASCADE,
          content      TEXT NOT NULL,
          source       TEXT NOT NULL,
          created_at   INTEGER NOT NULL
        );
        CREATE INDEX idx_highlight_ai_notes_highlight
          ON highlight_ai_notes(highlight_id, created_at);
      `)
    }
  },
  {
    version: 8,
    up: (db) => {
      /**
       * 学习脉络单独成表，不复用 ai_results（那张表强制 book_id）。
       * 同一时刻只留一条 status=active，由 replaceActiveTrack 归档旧行保证；
       * 不加部分唯一索引，避免和 spec 的 DDL 分叉。
       */
      db.exec(`
        CREATE TABLE tracks (
          id TEXT PRIMARY KEY,
          goal_text TEXT NOT NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE track_nodes (
          id TEXT PRIMARY KEY,
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          parent_id TEXT,
          title TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          depth INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX idx_track_nodes_track ON track_nodes(track_id, sort_order);
        CREATE TABLE track_node_books (
          track_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          source TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (node_id, book_id)
        );
        CREATE INDEX idx_track_node_books_book ON track_node_books(book_id);
        CREATE TABLE track_ai_results (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          task TEXT NOT NULL,
          scope_key TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          payload TEXT NOT NULL,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          UNIQUE (track_id, task, scope_key, prompt_version, model)
        );
      `)
    }
  },
  {
    version: 9,
    up: (db) => {
      /**
       * 书架置顶。用时间戳而不是布尔值：同样是置顶，后置顶的排在前面更符合直觉。
       * 上限（2 本）由 repo 在写入时校验，DDL 不表达业务规则。
       */
      db.exec(`
        ALTER TABLE books ADD COLUMN pinned_at INTEGER;
        CREATE INDEX idx_books_pinned ON books(pinned_at DESC) WHERE pinned_at IS NOT NULL;
      `)
    }
  },
  {
    version: 10,
    up: (db) => {
      /** 学习脉络功能已移除，清掉它留下的表。先删子表，避免外键引用报错。 */
      db.exec(`
        DROP TABLE IF EXISTS track_ai_results;
        DROP TABLE IF EXISTS track_node_books;
        DROP TABLE IF EXISTS track_nodes;
        DROP TABLE IF EXISTS tracks;
      `)
    }
  },
  {
    version: 11,
    up: (db) => {
      /**
       * reading_time 从「一天一行」改成「一天一本书一行」。
       *
       * 旧数据无法追溯书籍归属，全部归入 book_id = '' 的早期记录桶，
       * 而不是猜一个 bookId。不设外键：删书不该让累计阅读时长变少。
       */
      db.exec(`
        CREATE TABLE reading_time_v11 (
          day        TEXT NOT NULL,
          book_id    TEXT NOT NULL DEFAULT '',
          seconds    INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (day, book_id)
        );
        INSERT INTO reading_time_v11 (day, book_id, seconds, updated_at)
          SELECT day, '', seconds, updated_at FROM reading_time;
        DROP TABLE reading_time;
        ALTER TABLE reading_time_v11 RENAME TO reading_time;
        CREATE INDEX idx_reading_time_book ON reading_time(book_id);
      `)
    }
  },
  {
    version: 12,
    up: (db) => {
      /**
       * 阅读计划与每日进度快照。
       *
       * 快照取当天最大值（只增不减），重读回退不会污染节奏；
       * 两张表都跟随书籍删除级联 —— 书没了，计划与快照就没有意义。
       */
      db.exec(`
        CREATE TABLE reading_plans (
          book_id     TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
          target_date TEXT NOT NULL,
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL
        );
        CREATE TABLE reading_progress_daily (
          book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          day        TEXT NOT NULL,
          percent    REAL NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (book_id, day)
        );
        CREATE INDEX idx_progress_daily_book ON reading_progress_daily(book_id, day);
      `)
    }
  },
  {
    version: 13,
    up: (db) => {
      /**
       * 阅读锚点与「当天忽略远端跳转」的记录。
       *
       * 锚点 = 上次真正阅读的位置（读满 30 秒或确认更新进度时前移），
       * 与 reading_progress（当前停留位置）分开存：翻目录跳到别处不会把它带走，
       * 「回到阅读位置」才有落点。两张表都跟随书籍删除级联。
       */
      db.exec(`
        CREATE TABLE reading_anchors (
          book_id    TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
          chapter_id INTEGER,
          cfi        TEXT NOT NULL,
          percent    REAL NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE reading_jump_ignores (
          book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
          day     TEXT NOT NULL
        );
      `)
    }
  }
]
