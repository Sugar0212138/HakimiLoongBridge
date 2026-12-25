# C6、M02 按页读取复用本次已核对的 PDF 索引

## 1. 修改动机

降低打开长篇论文某一页、按章节补读和核对原图时的临时内存占用。继续兼容已有索引和按历史文件版本回看。

## 2. 原有问题

文件版本核对已改为分块读取。按页查阅仍会在一次操作中读取两份完整的提取文本索引。初次建索引时，Python 还要同时保留所有页的文本与最终 JSON 字符串。

## 3. 根因定位

在 `readProjectFile` 进入 PDF 分支后跟踪 `index.json` 的读取次数。`indexPaper` 已返回索引，随后按版本调用的 `readEvidencePage` 又从磁盘读取。先加计数断言，修改前实测 2 次，预期 1 次。

## 4. 方案与取舍

让本次请求直接复用索引。回看旧工单仍按当时的版本从磁盘加载。Python 按页和书签依次写出同一份 JSON，Node 确认子进程成功且 JSON 完整才发布。无需持久化第二种格式或在后台保留全文。

## 5. 核心模块

`src/backend/project-reader.mjs`、`src/backend/literature-evidence.mjs`、`src/backend/pdf-reader.py` 和 `tests/backend/literature-evidence.test.mjs`。保留调用端的文件版本和权限复核。

## 6. 验证与实际结果

两端离线 `check:pdf` 均已渲染成功。Windows 复用 PDFium Python 绑定 5.14.0，Ubuntu 24.04 WSL 使用独立环境 5.16.0，Pillow 均为 13.0.0。Windows 文献专项 11/11。WSL 文献与打包专项 15/15。真实提取合成双页文档，两项书签均指向正确物理页。文本、原图和章节每次命中均只读一次索引。

Windows 独立 Node 进程各两次。修改前读取两次，RSS 结束值较开始增加 53.63、67.00 MiB，耗时 59.36、58.58 毫秒。修改后读取一次，分别增加 32.64、32.52 MiB，耗时 30.69、30.50 毫秒。四次均返回第 102 页并正确标注截断。

Ubuntu 24.04 WSL 独立 Python 进程依次按旧版、工作区版，再按相反顺序提取同一合成 PDF。每轮解析后的索引完全相同，220 页，2927980 个字符。旧版峰值 RSS 为 30.09、30.40 MiB，耗时 2.900、2.303 秒。工作区版峰值 RSS 为 22.50、22.51 MiB，耗时 3.035、2.660 秒。此样例中内存较低，两次初次提取耗时均较长。

## 7. 限制与风险

Node 内存数字仅为合成索引单次调用前后差值，Linux 峰值只覆盖独立阅读进程。测试时同机有其他负载，样本量不足以推断普遍的速度变化。未测真实论文、整机内存或长期驻留。Node 仍然需要载入一份完整索引。原有 v1 目录可以直接回退。

## 8. Git 提交与可复现实验

基线 `e99107df2940858f98dfea0752389c971aba8cd7`，本轮未提交。运行 `node --test tests/backend/literature-evidence.test.mjs`。性能样例用 `node --expose-gc`、独立临时目录和内容为 `%PDF-fixture` 的占位文件，在对应摘要的 v1 目录逐页写入紧凑索引。256 页各由四位十进制页码和 40956 个 a 构成，书签为空。显式 GC 后采集 `process.memoryUsage().rss` 和 `performance.now()`，调用一次 `readProjectFile` 读取第 102 页，返回时立即复测。此样例仅度量索引命中。

Linux 样例在临时目录按测试的最小 PDF 格式构造 220 个页面对象，页面尺寸 1050 × 1330，共用同一内容流。每页用 Helvetica 8 号，行距 11，位置 (10,1300) 开始，共 110 行，每行重复 `abcdef123456` 十次。用 `git show HEAD:src/backend/pdf-reader.py` 取得上述基线阅读器，两版均以同一独立环境执行 `python -I -X utf8 <阅读器> index <合成文件>`，标准输出分别写入临时文件。通过 `os.wait4` 取 `ru_maxrss` 除以 1024。解析两个 JSON 比较页文与书签。
