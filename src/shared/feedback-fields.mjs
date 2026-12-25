// Shared labels keep the form, export and offline summary on the same vocabulary.
export const categories = {bug:"异常", idea:"改进建议", experience:"使用不便", success:"顺利完成", privacy:"隐私或权限"};
export const areas = {handoff:"跨设备接续", workspace:"项目协作", dispatch:"派单与验收", gemini:"Gemini 网页",
  agy:"AGY", memory:"个人记忆", other:"其他"};
export const impacts = {minor:"不影响完成", workaround:"需要绕行", blocked:"无法继续", risk:"可能越权、覆盖或重复执行"};
export const setups = {unknown:"不提供", one:"单机", virtual:"同机跨环境", multi:"独立设备"};
export const isSensitive = report => report.category==="privacy" || report.impact==="risk";
