// Imported by the default executors. Do not load adapter implementations
// when opening history, polling receipts or cancelling an existing turn.
export async function adapter(dir,kind,input) {
  const {adapterRequest}=await import("./adapter-plugins.mjs");
  return adapterRequest(dir,kind,input);
}
