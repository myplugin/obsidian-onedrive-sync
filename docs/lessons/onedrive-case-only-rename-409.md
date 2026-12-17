# OneDrive 大小写改名触发 `409 — Name already exists` 复盘

## 一句话总结

把本地目录改成只差大小写的新名字（如 `_attachments/Obsidian-Plugins/` → `_attachments/obsidian-plugins/`）后，同步计划把同一批文件的"旧大小写路径"和"新大小写路径"当成两个不同条目，`matchMoves` 按 hash+size 把它们配成"移动"，再用 `PATCH {name, parentReference.id}` 把条目"移动"到它**本来就在**的目录、改成本来就有的名字——OneDrive 大小写不敏感，判定目标名字已被占用（占用者就是它自己），返回 `409 nameAlreadyExists`，整轮同步抛 `AggregateError` 失败；失败的 move 不会清理旧路径的 `prevSync`，于是每次同步都重复失败。

## 症状

```
plugin:onedrive-vault-sync:145 AggregateError:
    Error: _attachments/obsidian-plugins/copilot/skills/obsidian-markdown/references/PROPERTIES.md: batch PATCH failed: 409 — Name already exists
    ...
    Error: too many errors, stop the remaining tasks
        at async hv.runSync (plugin:onedrive-vault-sync:147:1299)
        at async hv.syncRun (plugin:onedrive-vault-sync:145:5420)
```

同一目录下只有**一部分**文件报错，而且每次同步报同一批路径。

## 触发条件

1. 远端此前同步过旧大小写路径（`prevSync` + delta 都有记录）；
2. 用户在本机把某层目录只改大小写（Windows/macOS 文件系统保留大小写，但 OneDrive 大小写不敏感）；
3. 目录内至少一个文件的内容与远端一致（hash+size 相同），能被 `matchMoves` 配对。

## 根本原因链路

```
本地 walk: _attachments/obsidian-plugins/...        (local)
远端 walk: _attachments/Obsidian-Plugins/...        (remote)
prevSync : _attachments/Obsidian-Plugins/...        (DB)
        ↓ ensembleMixedEnties 按精确字符串分组合并
同一个远端条目出现两个 key：
  _attachments/Obsidian-Plugins/...  {remote, prevSync}
  _attachments/obsidian-plugins/...  {local}
        ↓ detectMoves → matchMoves 按 quickXorHash + size 配对
新 key 被标记 local_moved_then_rename_remote，
旧 key 被标记 moved_away
        ↓ doActualSync step 2 → fsOnedrive.batchRename($batch PATCH)
PATCH /drive/items/{旧 id}  body: {name: "PROPERTIES.md",
                                  parentReference: {id: 新父目录的 id}}
        ↓ 新父路径按大小写不敏感解析 = 旧父目录（同一个文件夹）
目标文件夹里已有同名条目（就是被移动的条目自己，
或由 matchMoves 按内容错配过来的另一个同名文件）
        ↓
409 nameAlreadyExists → 整个 $batch 的失败被收集 → AggregateError
```

关键点：

- **路径字符串的大小写不是身份。** OneDrive 的命名空间大小写不敏感；`A/B.md` 和 `a/b.md` 是同一个条目。代码里 `mappings[key]` 的精确字符串分组、`matchMoves` 的"新路径空着"判断，都默认了两者是不同路径。
- **`matchMoves` 只按 `hash + size` 配对**，同内容文件（典型：多个技能目录里一模一样的 `LICENSE`）可能跨目录错配，进一步造成"把 A 目录的 LICENSE 移动到已经有一份 LICENSE 的 B 目录"——同样 409。
- **批量放大了故障**：step 2 把所有 move 放进一个 Graph `$batch`；单个 409 让整轮 sync 抛错，`prevSync` 的旧路径记录没被清理，下一轮重新生成同样的 move，形成死循环。
- 只有内容一致的文件被 `matchMoves` 选中才会走 move；内容变了的文件走"删除旧路径 + 上传新路径"，反而不会 409——这解释了为什么同一目录下只有一部分文件报错。

## 修复

`src/sync.ts` 新增纯函数 `mergeCaseInsensitivePaths`，在 `ensembleMixedEnties` 返回前、`detectMoves` 之前调用：

- 把只差大小写的 key 折叠成一条，代表 key 优先用**本地当前大小写**；
- 折叠后条目的三个身份（local / remote / prevSync）合并到一起 → 计划只会得到 `equal`（零 HTTP）或 `modified`（按同一路径上传，大小写不敏感地命中同一条目）；
- 远端保留原大小写，作为别名接受——与 OneDrive 自身的大小写不敏感语义一致；折叠每次同步都执行，无需迁移状态。

折叠规则（`remote` 缺失时不折叠）：

- 组内**至少有一个 remote 实体**。如果一条 remote 都没有，折叠 "local + prevSync only" 会把"重新上传"翻成"远端已删除→删本地"，绝不允许；
- 组内可能有**多个 remote / prevSync** 实体（前几轮部分失败留下的陈旧条目）。OneDrive 同名只有一个条目，折叠时只保留一个，多余的丢弃；
- 组内有多个 local 拼写时（大小写敏感文件系统，或历史遗留），只同步**不是 remote 拼写**的那一个（用户选择的新拼写），其余条目从**计划**中移除（不删磁盘文件），避免以后删除其中一个拼写时把共享的远端条目删掉。

### 第二轮：折叠后仍报 `no encrypted key ... before!`

第一版折叠把计划 key 改成**本地拼写**后，`FakeFsEncrypt` 的 `cacheMapOrigToEnc`（由远端 walk 填充，key 是远端拼写）查不到新拼写：

```
Error: no encrypted key _attachments/obsidian-plugins/.../FUNCTIONS_REFERENCE.md before!
```

`stat / readFile / readFileWithStat / rm` 都直接按精确字符串查表，于是 pull/merge 在 `fsRemote.stat(折叠 key)` 处抛错。修复：`FakeFsEncrypt` 增加大小写不敏感的 key 解析索引（`_keyEncOf`）：

- 先精确查，再按 `key.toLowerCase()` 查——OneDrive 路径大小写不敏感，两种拼写指向同一条目，语义正确；
- `rename()`/`batchRename()` 的**目标 key 仍然只做精确查找**：否则"只改大小写"的目标会被解析回源 key，把改名静默变成 no-op；
- 所有写入 cache 的地方（walk / mkdir / writeFile / rename / encryptEntity）同步维护小写索引。

同时观察到前几轮失败留下的"复活"现象（已删除的技能文件被 pull 回来）：`remote_is_created_then_pull` 发生在旧路径 `prevSync` 已被前一轮"成功 move"清掉、但远端条目实际没动的条目上。折叠规则放宽后（多个 remote / prevSync 也折叠），这类条目会重新并回一个实体，计划变为 `equal`/`modified`，不再走 pull。

回归测试：

- `tests/caseInsensitivePaths.test.ts`：目录级改名、同目录文件改名、远端缺失不折叠、重复 remote 折叠、多本地拼写只保留用户拼写、无关路径不折叠，并验证折叠后 `matchMoves` 不再产生 move 决策；
- `tests/fsEncrypt.test.ts`：`stat/readFile/rm` 用大小写不同的 key 仍命中同一远端条目；`rename` 目标保持请求的拼写。

### 第三轮：告警刷屏（本地两个拼写）

修完上一轮后功能正常，但每轮同步会为每个路径打印一条
`mergeCaseInsensitivePaths: 2 local paths differ only by case ...` 告警。
排查发现**磁盘上只有一个目录**（Node `readdirSync` 只列出一个大小写），
两个 local key 来自 Obsidian 的**内存 vault 索引**：在 Obsidian 外做只改大小写的
改名（资源管理器 / git / 另一台设备同步）后，索引里会同时保留旧拼写和新拼写的
条目，直到重启 Obsidian 重新索引。

处理：折叠逻辑本来就会丢弃这些陈旧条目（保留用户当前拼写），把**逐路径
`console.warn` 改成每次同步一条 `console.debug` 汇总**（Chrome 默认不显示
debug 级别），并说明陈旧条目来自 vault 索引。重启 Obsidian 后告警即消失。

## 明确的取舍

本修复**不把大小写改名传播到远端**：OneDrive 侧保持原拼写。原因是真正改名需要"临时名 → 目标名"两步 PATCH（Graph 对大小写不敏感的同名 PATCH 不会真正改大小写），还要按目录层级自顶向下处理，属于独立特性。就同步正确性而言，远端保留哪种拼写不影响身份；若后续要让远端也变成新拼写，应单独实现两步改名并用 `$batch` 之外的顺序执行。

## 可复用的教训

1. **路径作为身份时必须声明后端的比较规则**（大小写敏感 / 不敏感、Unicode 归一化）。组 key、去重、存在性判断都要遵守同一规则，而不是默认字符串相等。
2. **"目标路径不存在"的判断在大小写不敏感后端上可能为假**：`mappings[新路径]` 没有条目 ≠ 远端没有该名字。
3. **批量操作会把单点冲突升级为整轮失败**：Graph `$batch` 的每个子响应都要处理，且失败后要保证状态（prevSync/delta）可重入，否则会形成稳定的失败循环。