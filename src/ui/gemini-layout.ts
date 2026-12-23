import { mountOrUpdateTurnRail } from "./turn-rail.js";

export const geminiWorkspaceStart = '<bridge-gemini-workspace><div class="gemini-main">';
export const geminiWorkspaceEnd = `
  </div>
  <div class="gemini-width-grip" role="separator" aria-orientation="vertical" tabindex="0"
       aria-label="调整对话区宽度" title="左右拖动调整对话区宽度，双击恢复"></div>
  <aside class="gemini-side" aria-label="Gemini 对话设置和轮次">
    <button type="button" class="gemini-side-toggle" aria-expanded="true">收起右栏 ›</button>
    <details class="gemini-settings" open>
      <summary>对话与派单</summary>
      <div class="gemini-settings-body">
        <bridge-gemini-picker></bridge-gemini-picker>
        <bridge-project-relay></bridge-project-relay>
        <details>
          <summary>网页连接与操作</summary>
          <bridge-gemini-tunnel></bridge-gemini-tunnel>
          <div class="st-gemini-actions">
            <button type="button" class="st-gemini-btn" data-web-copy>复制任务</button>
            <button type="button" class="st-gemini-btn" data-web-open>打开 Gemini</button>
            <button type="button" class="st-gemini-btn" data-gemini-finish-turn>结束本轮</button>
          </div>
        </details>
      </div>
    </details>
    <div class="turn-rail hidden" data-gemini-outline></div>
  </aside>
</bridge-gemini-workspace>`;

const prefix = "bridge.gemini.layout.";
function store(key:string, value?:number) {
  try {
    if (value===undefined) localStorage.removeItem(prefix+key);
    else localStorage.setItem(prefix+key,String(value));
  } catch { /* This window still supports resizing without persistent storage. */ }
}
function load(key:string) {
  try { return Number(localStorage.getItem(prefix+key)) || 0; } catch { return 0; }
}

export function bindSizeGrip(grip:HTMLElement, element:HTMLElement, axis:"width"|"height") {
  const vertical = axis==="height";
  const position=(e:PointerEvent)=>vertical ? e.clientY : e.clientX;
  const min=vertical ? 48 : 216, max=vertical ? 600 : 520;
  const current=()=>element.getBoundingClientRect()[axis];
  const property="--gemini-"+axis;
  const apply=(value:number)=>{
    const size=Math.round(Math.max(min,Math.min(max,value)));
    element.style.setProperty(property,size+"px");
    element.toggleAttribute("data-sized",true);
    grip.setAttribute("aria-valuenow",String(size));
    return size;
  };
  grip.setAttribute("aria-valuemin",String(min));
  grip.setAttribute("aria-valuemax",String(max));
  const saved=load(axis);
  if (saved) apply(saved);
  let drag:{id:number;offset:number;size?:number} | undefined;
  grip.onpointerdown=e=>{
    if (e.button!==0 || drag) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,offset:current()+position(e)};
  };
  grip.onpointermove=e=>{
    if (drag?.id===e.pointerId) drag.size=apply(drag.offset-position(e));
  };
  grip.onlostpointercapture=e=>{
    if (drag?.id!==e.pointerId) return;
    if (drag.size) store(axis,drag.size);
    drag=undefined;
  };
  const reset=()=>{
    store(axis);
    element.style.removeProperty(property);
    element.toggleAttribute("data-sized",false);
    grip.removeAttribute("aria-valuenow");
  };
  grip.ondblclick=reset;
  grip.onkeydown=e=>{
    const delta=e.key===(vertical?"ArrowUp":"ArrowLeft") ? 16 : e.key===(vertical?"ArrowDown":"ArrowRight") ? -16 : 0;
    if (delta) { e.preventDefault(); store(axis,apply(current()+delta)); }
    else if (e.key==="Home") reset();
  };
}

export function bindGeminiWorkspace(root:HTMLElement, copy:(text:string)=>void, open:()=>void) {
  const side=root.querySelector<HTMLElement>(".gemini-side")!;
  const toggle=root.querySelector<HTMLButtonElement>(".gemini-side-toggle")!;
  const input=root.querySelector<HTMLTextAreaElement>("textarea[data-gemini-draft]")!;
  const dock=root.querySelector<HTMLElement>(".st-composer-dock,.wo-composer")!;
  const width=root.querySelector<HTMLElement>(".gemini-width-grip")!;
  const height=document.createElement("div");
  height.className="gemini-height-grip";
  height.tabIndex=0;
  height.setAttribute("role","separator");
  height.setAttribute("aria-orientation","horizontal");
  height.setAttribute("aria-label","调整输入框高度");
  height.title="上下拖动调整输入框高度，双击恢复自动高度";
  dock.before(height);
  bindSizeGrip(width,side,"width");
  bindSizeGrip(height,input,"height");
  const collapse=(fold:boolean)=>{
    root.classList.toggle("side-folded",fold);
    toggle.setAttribute("aria-expanded",String(!fold));
    toggle.textContent=fold ? "‹ 设置与轮次" : "收起右栏 ›";
    width.hidden=fold;
  };
  collapse(!!load("folded") || (root.clientWidth>0 && root.clientWidth<600));
  toggle.onclick=()=>{
    const fold=!root.classList.contains("side-folded");
    collapse(fold);
    store("folded",Number(fold));
  };
  root.querySelector<HTMLButtonElement>("[data-web-copy]")!.onclick=()=>copy(input.value);
  root.querySelector<HTMLButtonElement>("[data-web-open]")!.onclick=open;
  side.addEventListener("click",event=>{
    if (root.clientWidth<600 && (event.target as Element).closest("[data-turn-jump],[data-turn-edge]")) collapse(true);
  });
}

type TimelineItem={turn?:{draft?:string;prompt?:string;status:string;receipt?:{status:string}};web?:{query:string;preview?:boolean}};
export function geminiOutline(timeline:TimelineItem[]) {
  return timeline.map(({turn,web},index)=>{
    const status=turn?.status || (web?.preview ? "generating" : "completed");
    const running=["sent","pending","click_intent","generating"].includes(status);
    return {index,roundLabel:"#"+(index+1),prompt:turn?.draft || turn?.prompt || web?.query || "",
      status:running ? "running" : ["rejected","interrupted"].includes(status) ? "failed" :
        ["tool_confirmation","review","page_changed"].includes(status) ? "aborted" : status,
      meta:status==="tool_confirmation" ? "待确认" : running ? "进行中" :
        status==="review" ? "待核对" : turn?.receipt ? "Codex" : ""};
  });
}
export function updateGeminiOutline(panel:HTMLElement,timeline:TimelineItem[],esc:(v:unknown)=>string) {
  const rail=panel.closest("bridge-gemini-workspace")?.querySelector<HTMLElement>("[data-gemini-outline]");
  const scroll=panel.closest<HTMLElement>(".st-stage-body,.wo-chat-scroll");
  if (rail && scroll) mountOrUpdateTurnRail(rail,scroll,geminiOutline(timeline),esc);
}
