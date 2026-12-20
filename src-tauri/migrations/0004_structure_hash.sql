-- M3 增量结构同步：按书与卷保存结构哈希，未变化的卷可跳过重建。
ALTER TABLE books ADD COLUMN entities_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE volumes ADD COLUMN structure_hash TEXT NOT NULL DEFAULT '';