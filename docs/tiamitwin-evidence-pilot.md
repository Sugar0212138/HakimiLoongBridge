# TiamiTwin 单篇对照

使用 ACBridge Web，选已登记的只读项目（本机为 `bridge-smoke`）。两组使用同一份六页 v1 PDF、同一 Gemini 应用和模型、同一 Codex 模型、同一问题。先跑证据包组 B，再跑全文组 A。每次仅保留一轮，保留两份网页原答及各自的 `job_id`。[TiamiTwin v1 原文](https://arxiv.org/pdf/2609.22709v1)

## 网页输入

将原文件保存在项目目录的 `TiamiTwin-v1.pdf`。在 Bridge 切换至 Gemini 网页主控。B 组把下面两行放进 Bridge 输入框，点「复制任务」，手动粘贴到 ACBridge Web，只发送一次。B 的网页不附论文，关闭联网检索。Bridge 给两页摘文和两张原页图供 Codex 查证，Gemini 初次只收到证据包。

```text
/paper TiamiTwin-v1.pdf#page=3,4
TiamiTwin 能在多大程度上支撑 RaySimGPU 的这个论证？同一批已枚举路径做非相干功率求和，保留功率 P_keep > 0，省略功率至多 U_omit。请推导总功率低估的 dB 上界，用 P_keep = 1 mW、U_omit = 0.02 mW 计算。核查 §III-B 式 (5) 和 §IV-B，给物理页码、必要短摘录，区分代数推导和论文测量，说明对未枚举路径及 RMS 时延扩展能推出什么。最后附 job_id。
```

收到回答后保存原文，核对网页确已发送本轮，再点「结束本轮」。在 ACBridge Web 开一段干净的对话进行 A 组，把首行换成 `/paper-full TiamiTwin-v1.pdf`，第二行逐字保留。此轮给网页附上同一份 PDF。Gemini 和 Codex 都读全文。两轮保持相同的工具确认和检索设置。若断线且无法确认网页已发出，就标为「发送状态未知」，先核对已有消息和派单回执。重新复制同一轮会复用原有键。

## 结果记录

拿到两轮回答后运行以下命令，使用真实 job_id 替换 A_JOB 和 B_JOB。仅在已确认 A 组实际附上文件时传入 `--attached-pdf`，脚本会校验附件 SHA-256。

```powershell
node scripts/compare-literature.mjs --data-dir D:\agy-codex-bridge-data --baseline A_JOB --packet B_JOB --attached-pdf D:\agy-codex-bridge-smoke\TiamiTwin-v1.pdf
```

脚本核对题目、项目、PDF 内容哈希和 Codex 设置，从任务回执读取实际报告的输入 token，从审计记录合计成功工具回复的 UTF-8 JSON 字节数（含轮询、重试、重复呈现的结构化结果及原页的 base64），并统计成功的补读次数。手工上传的 PDF 原始字节单列。工具回复按 Bridge 生成的应用层载荷计量，HTTP 包头、网页内部处理和 Gemini 的 token 用量均无法由此测得。未知数显示 `null`。

| 判读项 | B 证据包组 | A 全文组 |
| --- | --- | --- |
| 原始回答及 job_id | 待网页实测 | 待网页实测 |
| 推导、数值与单位 | 待核对 | 待核对 |
| 两处定位与短摘录准确 | 待核对 | 待核对 |
| 路径集合、时延扩展、实验证据三处边界 | 待核对 | 待核对 |
| Codex 输入、回复字节、补读次数 | 待回执 | 待回执 |

## 人工核对基准

此节只供两轮作答后评分。分别按原文和下列依据判读，记录错误的页码或具体断言。这样即使两个回答给出同一个错误，也能识别出来。

- 设实际省略的功率为 `P_omit`。非相干求和给出 `P_total = P_keep + P_omit`。由对数单调性，低估量为 `10 log10(P_total/P_keep) ≤ 10 log10(1 + U_omit/P_keep)`。取题中数值得约 **0.0860 dB**。结论只覆盖本次已枚举集合，未枚举路径需要独立的功率界。
- PDF 物理第 3 页 §III-B 式 (5) 定义 RMS 时延扩展。它取功率加权二阶中心矩的平方根，涉及各抽头的位置和功率。作者将峰值对齐，并在峰值以下 15 dB 的阈值内取抽头。单独约束省略的功率，无法直接约束这个时延指标。[第 3 页](https://arxiv.org/pdf/2609.22709v1#page=3)
- PDF 物理第 4 页 §IV-B 给出测量均值 605 ns、随机模型中位数 232 ns、射线追踪跨种子均值 191 ns。它们用于比较该场景的信道表示。文中没有给出本题指定的同一批路径、保留与省略功率的配对实测。请标明 0.0860 dB 来自题设和推导。[第 4 页](https://arxiv.org/pdf/2609.22709v1#page=4)

两组若在关键结论、页码和边界上都答对，再对照补读后的传输量与 Codex 输入。若证据包漏掉关键条件，要记录为本篇的质量差异。单篇结果只用于决定是否扩大试验。
