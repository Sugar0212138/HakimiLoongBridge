import {geminiHandoffPrompt} from "../shared/gemini-prompt.mjs";

export function prepareMessage({text,draft,requestId,transfer}) {
  const prompt=geminiHandoffPrompt(text,draft,requestId,transfer);
  if(prompt.length>32000)throw Error("接力卡和消息超过网页消息长度，请缩短正文");
  return prompt;
}
