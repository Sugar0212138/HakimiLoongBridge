// Count insertions and deletions with a bounded Myers frontier. Do not
// mistake the size of an existing file for the size of this change.
const lines=text=>text ? text.replace(/\r?\n$/,"").split(/\r?\n/) : [];
function lineDiff(a,b) {
  let start=0,m=a.length,n=b.length;
  while(start<m && start<n && a[start]===b[start]) start++;
  while(m>start && n>start && a[m-1]===b[n-1]) {m--;n--;}
  m-=start;n-=start;
  if (!m || !n) return {added:n,removed:m};
  const v=new Map([[1,0]]);
  let work=0;
  for(let d=0;d<=m+n;d++) {
    for(let k=-d;k<=d;k+=2) {
      if (++work>250000) return {added:n,removed:m,upper_bound:true};
      let x=k===-d || k!==d && v.get(k-1)<v.get(k+1) ? v.get(k+1) : v.get(k-1)+1;
      let y=x-k;
      while(x<m && y<n && a[start+x]===b[start+y]) {x++;y++;work++;}
      v.set(k,x);
      if (x>=m && y>=n) return {added:(d+n-m)/2,removed:(d+m-n)/2};
    }
  }
}

const branches=s=>(s.match(/\b(?:if|elif|for|while|except|catch|case)\b|&&|\|\||\?(?![?.])/g)||[]).length;
function signatures(file,rows) {
  const values=new Map();
  for(const text of rows) {
    const line=text.trim();
    if (!/^(?:export\b|public\b|(?:async )?def [a-zA-Z]|class |module\.exports|extern\b|__global__)/.test(line) &&
        !(/\.(?:h|hpp|cuh)$/.test(file) && /^[\w:*& ]+\([^)]*\)/.test(line))) continue;
    const signature=line.split(/[;{]/,1)[0].replace(/\s+/g," ").trim();
    if (!signature) continue;
    const name=signature.match(/(?:function|class|def|const|var|let|interface|type)\s+([\w$]+)/)?.[1] ||
      signature.match(/([\w$]+)\s*\(/)?.[1] || signature;
    values.set(signature,file+"#"+name);
  }
  return values;
}

export function measureQuality(policy,before,after,paths) {
  const totals={new_files:0,added:0,removed:0,complexity:0,interfaces:[],files:[],violations:[]};
  const unplanned=new Set();
  for (const path of paths) {
    const prev=before.find(f=>f.path===path),next=after.find(f=>f.path===path);
    if (prev?.missing) totals.new_files++;
    if (prev?.text===undefined || next?.text===undefined) {
      totals.violations.push(path+" · 无法测量全部改动");continue;
    }
    const a=lines(prev.text),b=lines(next.text);
    const delta=lineDiff(a,b);
    const complexity=Math.max(0,branches(next.text)-branches(prev.text));
    totals.files.push({path,...delta,complexity});
    totals.added+=delta.added;
    totals.removed+=delta.removed;
    totals.complexity+=complexity;
    if (delta.upper_bound) totals.upper_bound=true;
    const old=signatures(path,a),current=signatures(path,b);
    for (const [left,right] of [[old,current],[current,old]]) {
      for (const [sig,name] of left) if (!right.has(sig) && !policy.planned?.includes(name)) unplanned.add(name);
    }
  }
  totals.interfaces=[...unplanned].slice(0,50);
  totals.interface_count=unplanned.size;
  for (const [name,key,label] of [["new_files","maxNewFiles","新增文件"],["added","maxAdded","新增行"],
    ["complexity","maxComplexity","分支增量"],["interface_count","maxInterfaces","未计划接口"]]) {
    if (totals[name]>policy[key]) totals.violations.push(label+" "+totals[name]+" > "+policy[key]);
  }
  totals.status=totals.violations.length ? policy.mode==="block" ? "blocked":"warning" : "passed";
  return totals;
}

export function reworkScope(order,record) {
  const affected=record.changed_files?.length ? record.changed_files : order.scopeFiles;
  const issues=record.checks.filter(c=>c.status!=="passed").map(c=>({
    check_id:c.id,requirements:c.requirement_ids || [],cases:c.failures || [],files:affected,
    reason:c.blocker || c.category || c.status
  }));
  if (record.quality?.status==="blocked") issues.push({reason:"quality",files:affected,details:record.quality.violations});
  for (const s of record.independent_review?.stages || []) {
    if(s.verdict==="changes") issues.push({reason:s.phase,files:[...new Set(s.findings.map(r=>r.file))],details:s.findings});
  }
  return issues;
}
