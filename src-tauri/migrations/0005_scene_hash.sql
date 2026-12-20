-- M3 单卷场景级增量：卷容器、场景、章分别保存结构哈希。
ALTER TABLE volumes ADD COLUMN container_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE scenes ADD COLUMN structure_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN structure_hash TEXT NOT NULL DEFAULT '';