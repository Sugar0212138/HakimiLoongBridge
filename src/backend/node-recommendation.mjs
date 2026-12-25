// Ranking only receives results already filtered by Core. It has no
// caller credentials, deployment endpoints, budget or job creation API.
export async function recommend(a,{candidates},ctx,rules) {
  const rows=(await candidates(ctx.check)).map(row=>row.blocked?row:{...row,
    reason:row.estimate===null?"没有同版本成功记录，仅可手动固定":rules?.reason??"已核对，使用同版本历史中位数"});
  const eligible=rows.filter(r=>!r.blocked&&(a.pinned?r.source===a.pinned:r.estimate!==null));
  // Inputs must be present already. Transfer cost is zero for all candidates.
  eligible.sort((a,b)=>a.estimate-b.estimate||(rules?.tie==="memory"?b.memoryMiB-a.memoryMiB:0)||
    b.cores-a.cores||b.memoryMiB-a.memoryMiB||a.source.localeCompare(b.source));
  return {rows,chosen:eligible[0]?.source,checked:Date.now()};
}
