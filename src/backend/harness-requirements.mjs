import { digest } from "./harness-profile.mjs";

// Identities belong to the registration and caller. Only a verified parent
// may supply continuity across rework. A revised assertion gets a new revision.
export function requirementsFor({a,key,parent,criteria,criterionChecks,checks,definitions}) {
  if (a.requirement_keys && a.requirement_keys.length!==a.acceptance_criteria.length)
    throw Error("需求键需与验收条件逐项对应");
  const keys=new Set();
  return criteria.map((expected,i)=>{
    const named=a.requirement_keys?.[i];
    const old=parent?.requirements?.find(r=>named ? r.key===named : r.expected===expected);
    const local=named ?? old?.key ?? "item-"+digest([expected,i]).slice(0,20);
    if (keys.has(local)) throw Error("同一申请的需求键不能重复");
    keys.add(local);
    const id=old?.requirement_id || "req-"+digest([key,local]).slice(0,32);
    const entries=criterionChecks[i].flatMap(check_id=>{
      const entry=checks.find(c=>c.id===check_id)?.entry;
      return entry ? [{check_id,...entry}] : [];
    });
    const revision=digest([id,a.task_id,a.plan_id,a.step_id,a.goal,a.constraints||[],expected,
      criterionChecks[i].map(id=>[id,definitions[id]])]);
    return {key:local,requirement_id:id,revision_id:"rev-"+revision.slice(0,32),expected,entries};
  });
}

// Read the exact named case, even when the public case list was truncated.
// A diagnostic belongs to the same TAP block as the assertion, never to
// another test in the suite. Empty, skipped and incomplete runs cannot pair.
export function observeEntry(summary,check,output) {
  const e=check.entry;
  if (!e) return;
  const marker="bridge-entry "+e.path+"#"+e.operation;
  const lines=output.replaceAll("\\#","#").split(/\r?\n/);
  summary.observation="unconfirmed";
  if (check.format==="marker") {
    if (summary.status==="passed" && lines.includes(marker)) summary.observation="verified";
  } else {
    const c=summary.cases;
    const indexes=lines.flatMap((l,i)=>/^(?:not )?ok \d+ - /.test(l) ? [i] : []);
    const targets=indexes.filter(i=>lines[i].replace(/^(?:not )?ok \d+ - /,"")===e.caseName);
    if (targets.length===1 && indexes.length===c.tests && c.tests===c.passed+c.failed &&
        c.skipped===0 && c.cancelled===0 && c.todo===0 && c.tests>0) {
      const i=targets[0], block=lines.slice(i,indexes.find(j=>j>i));
      if (block.includes("# "+marker)) {
        if (summary.status==="passed" && lines[i].startsWith("ok ")) summary.observation="verified";
        if (e.expectedFailure && summary.status==="failed" && summary.category==="code" &&
            summary.exit_code===1 && c.failed===1 && lines[i].startsWith("not ok ") &&
            block.includes("  failureType: 'testCodeFailure'") && block.includes("  code: 'ERR_ASSERTION'") &&
            block.includes("  error: '"+e.expectedFailure+"'")) summary.observation="expected_failure";
      }
    }
  }
  if (summary.status==="passed" && summary.observation!=="verified") {
    summary.status="insufficient";
    summary.category="unknown";
    summary.next="缺少已登记的实际入口观察结果，请核对入口及其专用测试";
  }
}

function mapped(req,id) {
  return (req.requirements || []).filter((_,i)=>req.criterionChecks[i].includes(id));
}
export function linkObservations(record,req,parent) {
  for (const result of record.checks) {
    const requirements=mapped(req,result.id);
    result.requirement_ids=requirements.map(r=>r.requirement_id);
    if (result.status!=="passed" || !requirements.some(r=>r.entries.some(e=>e.check_id===result.id && e.expectedFailure))) continue;
    const before=parent?.row, source=before?.checks.find(c=>c.id===result.id);
    const versions=mapped(parent?.request || {},result.id).map(r=>r.revision_id);
    if (before?.status==="failed" && before.category==="code" && before.version===record.baseline_version &&
        before.version!==record.version && source?.observation==="expected_failure" &&
        req.definitions[result.id]===parent.request.definitions[result.id] &&
        requirements.every(r=>versions.includes(r.revision_id))) {
      result.before={work_order_id:before.work_order_id,job_id:before.job_id,round:before.round,
        evidence_id:source.from || before.evidence_id,version:before.version,observation:source.observation};
    } else {
      result.status="insufficient";
      result.category="unknown";
      result.next="缺少同一需求修订和同一入口检查在修复前的预期断言失败";
    }
  }
}

export function assessments(order,row) {
  const req=order.changeRequest;
  return order.verification.map((criterion,i)=>{
    const item=req.requirements?.[i];
    const ids=req.criterionChecks?.[i] ?? req.checkIds;
    const checks=ids.map(id=>row.checks.find(c=>c.id===id)?.status || "not_run");
    const human=item ? !item.entries.length : !ids.length;
    const reviewed=row.review?.results.some(r=>r.criterion===criterion);
    const status=row.stale ? "stale" : checks.includes("failed") ? "failed" :
      checks.find(s=>s!=="passed") || (human && !reviewed ? "pending_manual" : "passed");
    return {criterion,expected:criterion,check_ids:ids,status,source:human?"human":"bridge",
      requirement_id:item?.requirement_id ?? null,revision_id:item?.revision_id ?? null,
      entries:item?.entries || [],task_id:req.taskId ?? null,plan_id:req.planId ?? null,step_id:req.stepId ?? null,
      evidence_id:row.evidence_id ?? null};
  });
}
