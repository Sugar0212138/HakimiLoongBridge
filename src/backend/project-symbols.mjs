import path from "node:path";

const reserved=new Set("return if for while switch case else sizeof new try catch throw function class const let var export import from void def async public auto int string true false this".split(" "));
const id=/[A-Za-z_$][\w$]{0,119}/g;
const declaration=/^(?:(?:export|default|public|static|async|inline|extern|virtual|template|__global__|__host__|__device__)\s+)*(?:(?:function|def|class|interface|type|struct|enum|const|let|var|auto)\s+|(?:[\w:<>*&]+\s+){1,5}(?=[\w$]+\s*\([^;]*\)\s*(?:const\s*)?[{;]))([\w$]+)/;
const testPath=p=>/(?:^|\/)(?:tests?|specs?)\/|[._-](?:test|spec)\./i.test(p);

// This is a lexical index. Only the text location is observed. Resolving a
// token against a unique spelling is still a static, not a runtime, claim.
export function parseSource(info,text) {
  const file=info.rel,defs=[],refs=[],imports=[];
  const doc=/\.md$/i.test(file);
  const adr=doc && /(?:^|\/)(?:adr|decisions)(?:\/|[-.])/i.test(file);
  const config=/\.(?:json|ya?ml|toml|ini)$/i.test(file);
  const rows=text.split(/\r?\n/);
  let owner="",indent=0,depth=0,truncated=false;
  const python=/\.py$/i.test(file);
  for(let i=0;i<rows.length;i++) {
    if (defs.length+refs.length+imports.length>12000) {truncated=true;break;}
    let raw=rows[i];
    if (raw.length>4096) {truncated=true;raw=raw.slice(0,4096);}
    const line=i+1,trim=raw.trim();
    if (!trim) continue;
    if (!doc && !config) {
      const dep=trim.match(/(?:^#include\s*|(?:from|import)\s*|require\s*\(\s*)["<']([^"'>]+)["'>]/) ||
        trim.match(/^(?:from|import)\s+([\w.]+)/);
      if (dep) {imports.push({line,target:dep[1]});continue;}
      if (/^(?:\/\/|\/\*|\*|#)/.test(trim)) continue;
      raw=raw.split("//",1)[0];
    }
    if (config) {
      for(const match of raw.matchAll(/["']?([A-Za-z_]\w*)["']?\s*[:=]/g)) defs.push({line,name:match[1],kind:"config"});
      continue;
    }
    const leading=raw.search(/\S/);
    if (owner && (python ? leading<=indent : !depth)) owner="";
    const name=!doc && !/^(?:return|if|while|throw|for|switch)\b/.test(trim) && declaration.exec(trim)?.[1];
    if (name && !reserved.has(name) && (!owner || python)) {
      owner=name;indent=leading;
      defs.push({line,name,kind:/\b(?:interface|struct|class|public|export|extern|__global__)\b/.test(trim) ? "interface":"symbol"});
    }
    if (!doc && !python) depth=Math.max(0,depth+(raw.match(/{/g)||[]).length-(raw.match(/}/g)||[]).length);
    const tokens=new Set();
    for (const m of raw.matchAll(id)) {
      const word=m[0];
      if (word===owner || reserved.has(word) || tokens.has(word)) continue;
      tokens.add(word);
      const suffix=raw.slice(m.index+word.length);
      const kind=doc ? "decision" : /^\s*(?:<<<.*?>>>)?\s*\(/.test(suffix) ? "call" :
        /\.\s*$/.test(raw.slice(0,m.index)) ? "property" : "reference";
      if (!doc || adr) refs.push({line,owner,word,kind});
    }
  }
  return {path:file,version:info.version,defs,refs,imports,test:testPath(file),truncated};
}

function relation(map,key,edge) {
  if(!map.has(key)) map.set(key,[]);
  map.get(key).push(edge);
}
const symbol=(file,name="")=>file+"#"+name;
const point=(doc,line,name,kind,confidence)=>({path:doc.path,line,version:doc.version,name,kind,confidence});

export function impactGraph(docs,target,depth=6) {
  const names=new Map(),modules=new Map(),inbound=new Map(),matches=[],decisions=[];
  const files=new Set(docs.map(d=>d.path)),tests=new Set(),affected=new Set();
  let truncated=false,edges=0;
  for (const doc of docs) {
    for (const alias of new Set([doc.path,path.posix.basename(doc.path),doc.path.replace(/\.\w+$/,"")]))
      relation(modules,alias,doc.path);
    if (doc.path===target) matches.push(point(doc,1,"","module","observed"));
    for (const d of doc.defs) {
      const item=point(doc,d.line,d.name,d.kind,"observed");
      relation(names,d.name,item);
      if (d.name===target || symbol(doc.path,d.name)===target || doc.path===target) matches.push(item);
    }
  }
  for (const doc of docs) {
    for(const imp of doc.imports) {
      const resolved=path.posix.normalize(path.posix.join(path.posix.dirname(doc.path),imp.target));
      const options=files.has(resolved) ? [resolved] : modules.get(resolved) || modules.get(imp.target) || [];
      for(const dest of options.slice(0,8)) relation(inbound,symbol(dest),point(doc,imp.line,"","import",options.length===1?"static":"inferred"));
    }
    for(const ref of doc.refs) {
      const possible=names.get(ref.word);
      if (!possible) continue;
      if (possible.length>8) truncated=true;
      for (const dest of possible.slice(0,8)) {
        if (++edges>120000) {truncated=true;break;}
        const confidence=ref.kind==="decision" ? "mention" : possible.length===1 && ["call","property"].includes(ref.kind) ? "static":"inferred";
        relation(inbound,symbol(dest.path,dest.name),point(doc,ref.line,ref.owner,ref.kind,confidence));
      }
    }
  }
  const queue=matches.slice(0,40).map(m=>[m]),paths=[],seen=new Set();
  if (matches.length>40) truncated=true;
  while(queue.length) {
    const chain=queue.shift(), end=chain.at(-1),key=symbol(end.path,end.name);
    affected.add(end.path);
    if (testPath(end.path)) tests.add(end.path);
    if (seen.has(key)) continue;
    seen.add(key);
    const incoming=inbound.get(key)||[];
    if (chain.length>depth) {if(incoming.length) truncated=true;continue;}
    for (const edge of incoming) {
      if (edge.kind==="decision") {if(decisions.length<20) decisions.push(edge);else truncated=true;continue;}
      if (chain.some(n=>symbol(n.path,n.name)===symbol(edge.path,edge.name))) continue;
      if(paths.length>=60) {truncated=true;break;}
      const next=[...chain,edge];
      paths.push(next);
      queue.push(next);
    }
  }
  return {matches:matches.slice(0,40),paths,decisions,affected:[...affected],tests:[...tests],truncated};
}
