// Core alone handles pre-submission fallback and interrupted turns.
export function planTurn({mode}) {
  return {mode,driver:mode==="exec"?"exec":"app-server"};
}
