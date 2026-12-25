import {harnessControls} from "./harness.js";

type Entry={card:{id:string;title:string;version:number;steps:string[]};digest:string};
type Shelf={revision:number;entries:Entry[]};
type Call=<T>(input:Record<string,unknown>)=>Promise<T>;

export async function showChecklists(host:HTMLElement,call:Call,expected:number,status:HTMLElement) {
  const {element,button,group,hint}=harnessControls;
  const request=<T>(input:Record<string,unknown>)=>call<T>({op:"content",input,expected});
  function details(entry:Entry,expanded=false) {
    const {card,digest}=entry;
    const panel=group("外部清单 · "+card.title,expanded);
    panel.append(hint(card.id+" · v"+card.version+" · 作者身份未核验"));
    const label=hint("SHA-256 · "+digest);
    label.style.overflowWrap="anywhere";
    panel.append(label);
    const list=element("ol");
    for(const step of card.steps)list.append(element("li",step));
    panel.append(list);
    return panel;
  }
  function show({revision,entries}:Shelf) {
    const review=element("div"),file=element("input");
    file.type="file";file.accept=".json";file.hidden=true;
    file.setAttribute("aria-label","选择外部核对清单");
    let current=0;
    function confirm(label:string,entry:Entry,input:Record<string,unknown>) {
      const token=++current;
      const cancel=()=>{current++;review.replaceChildren();};
      review.replaceChildren(details(entry,true),button(label,status,async()=>{
        if(token!==current||!review.isConnected)return;
        const updated=await request<Shelf>({...input,revision,confirm:entry.digest});
        if(review.isConnected)show(updated);
      },true),button("取消",status,cancel));
      review.scrollIntoView({block:"nearest"});
    }
    file.onchange=async()=>{
      const chosen=file.files?.[0];
      if(!chosen)return;
      const token=++current;
      file.value="";status.textContent="";review.replaceChildren();
      try {
        if(chosen.size>16384)throw Error("清单须在 16 KiB 内");
        const text=await chosen.text();
        const entry=await request<Entry>({action:"preview",revision,text});
        if(token!==current||!review.isConnected)return;
        const old=entries.find(row=>row.card.id===entry.card.id);
        confirm(old?"确认替换 v"+old.card.version:"确认保存清单",entry,{action:"save",text});
      } catch(e){status.textContent=String(e);}
    };
    host.replaceChildren(hint("外部文字仅供人工参考。请核对来源和全部步骤，不要据此提供凭据。"),
      file,button("导入核对清单",status,()=>file.click()),review);
    for(const entry of entries) {
      const panel=details(entry);
      panel.append(button("移除清单",status,()=>confirm("确认移除清单",entry,
        {action:"remove",id:entry.card.id})));
      host.append(panel);
    }
  }
  show(await request<Shelf>({action:"list"}));
}
