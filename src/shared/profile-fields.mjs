// Local templates are suggestions, never requirements from the employer.
export const directions={
  hpc:{label:"HPC 工程师简历",requirements:["GPU 性能分析","并行优化","数值正确性"]},
  infra:{label:"AI Infra 工程师简历",requirements:["作业调度","资源管理","可靠性设计"]},
  agent:{label:"Agent 开发工程师简历",requirements:["工具协议","可靠性设计","Agent 评测","上下文管理"]},
  phd:{label:"博士申请科研履历",requirements:["研究方法","实验设计","科研产出","可复现性"]},
};
export const profileRoles={design:"方案设计",implement:"本人实现",test:"验证与评测",research:"研究与推导",write:"撰写",review:"评审"};
export const profileKinds={file:"项目资料",writing:"写作验收",order:"工单验收",delivery:"Git 交付",reference:"工作空间引用"};
export const publications={none:"研究经历",thesis:"学位论文",preprint:"预印本",submitted:"在投",accepted:"已录用",published:"已发表",software:"研究软件",external:"他人文献（仅背景）"};
export const profileUses={resume:"简历",interview:"面试",academic:"科研申请"};
export const skillExamples={
  "GPU 性能分析":["cuda profiling","nsight","性能剖析","kernel profiling"],
  "并行优化":["访存优化","并行计算","算子调优"],"数值正确性":["误差分析","精度验证"],
  "可靠性设计":["断线恢复","恢复中断任务","幂等","故障恢复"],
  "作业调度":["任务调度","队列调度"],"资源管理":["资源预算","显存管理"],
  "工具协议":["mcp","工具契约"],"Agent 评测":["智能体评测","agent evaluation"],
  "上下文管理":["上下文接续"],"实验设计":["对照实验"],"研究方法":["理论推导"],
  "科研产出":["论文撰写"],"可复现性":["实验复现"],
};
export function suggestedSkills(text) {
  const lower=text.toLowerCase();
  return Object.keys(skillExamples).filter(k=>[k,...skillExamples[k]].some(v=>lower.includes(v.toLowerCase())));
}
