import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createNgrokTunnel } from "../../src/desktop/ngrok-tunnel.mjs";

const origin = "https://bridge-example.ngrok-free.dev";
const tunnel = {public_url:origin, config:{addr:"http://127.0.0.1:8787"}};
function fixture({running = [], health = true, resource = origin + "/mcp"} = {}) {
  const launches = [];
  let kills = 0;
  const manager = createNgrokTunnel({
    get: async url => ({ok:true, json: async () => {
      if (url.endsWith("/healthz")) return {ok:health, transport:"streamable-http", mode:"read-only", loopbackOnly:true};
      if (url.endsWith("/oauth-protected-resource")) return {resource};
      assert.equal(url, "http://127.0.0.1:4040/api/tunnels");
      return {tunnels:running};
    }}),
    launch(exe, args, options) {
      launches.push({exe,args,options}); running = [tunnel];
      return Object.assign(new EventEmitter(), {kill(){kills++; running = []; return true;}});
    },
    pause:async () => {},
    env:{},
  });
  return {manager, launches, kills:() => kills};
}

test("read-only dispatch check requires both the expected ngrok origin and local upstream", async () => {
  for (const [running, expected] of [[[], "unconfirmed"], [[tunnel], "matched"],
    [[{...tunnel,config:{addr:"localhost:7000"}}], "conflict"], [[{...tunnel,public_url:"https://other.example"}],"conflict"]]) {
    const f = fixture({running});
    assert.equal(await f.manager.status(origin),expected);
    assert.equal(f.launches.length,0);
  }
});

test("Gemini tunnel launches once with the configured HTTPS URL and can stop its own process", async () => {
  const f = fixture();
  const a = f.manager.start(), b = f.manager.start();
  assert.equal(a, b);
  assert.deepEqual(await a, {url:origin + "/mcp", owned:true});
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.launches[0].args, ["http","http://127.0.0.1:8787","--url",origin]);
  assert.equal(f.launches[0].options.shell, false);
  assert.equal((await f.manager.start()).owned, true);
  assert.equal(f.launches.length, 1);
  assert.equal(f.manager.stop(), true);
  assert.equal(f.kills(), 1);
});

test("Gemini tunnel reuses a matching external tunnel and never stops it", async () => {
  const f = fixture({running:[tunnel]});
  assert.deepEqual(await f.manager.start(), {url:origin + "/mcp", owned:false});
  assert.equal(f.manager.stop(), false);
  f.manager.shutdown();
  assert.equal(f.launches.length, 0);
  assert.equal(f.kills(), 0);
});

test("Gemini tunnel never starts on missing MCP, an unconfigured address, or a conflicting tunnel", async () => {
  for (const [f, reason] of [
    [fixture({health:false}), /Web MCP/],
    [fixture({resource:"http://127.0.0.1:8787/mcp"}), /HTTPS/],
    [fixture({running:[{...tunnel, config:{addr:"http://127.0.0.1:9999"}}]}), /其他 ngrok/],
  ]) {
    await assert.rejects(f.manager.start(), reason);
    assert.equal(f.launches.length, 0);
  }
});

test("inspection opens only the fixed loopback UI and never reads captured requests", async () => {
  const checked = [];
  const get = async url => {
    checked.push(url);
    return {ok:true, json:async () => ({tunnels:[]})};
  };
  const manager = createNgrokTunnel({get});
  assert.equal(await manager.inspectorUrl("https://untrusted.example/"), "http://127.0.0.1:4040/");
  assert.deepEqual(checked, ["http://127.0.0.1:4040/api/tunnels"]);
  const offline = createNgrokTunnel({get:async () => { throw Error("offline"); }});
  await assert.rejects(offline.inspectorUrl(), /检查页/);
});
