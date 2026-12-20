-- 结构哈希语义调整：卷容器哈希不再包含由 scenes 行派生的 sceneIds。
-- 场景新增/删除/移动因此可以继续走卷内增量，而不再回退整卷重建。
-- 旧容器哈希无法直接比较，统一清空，由下次结构同步重建。
UPDATE volumes SET container_hash = '';