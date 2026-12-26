import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createShop } from '../fixtures/shop-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'api-anything.js');
const DEMO_HAR = path.join(ROOT, 'examples', 'demo-shop', 'shop.har');

function runMcpSession(messages, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, 'mcp'], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses = new Map();
    const rawLines = [];
    let stdoutBuf = '';
    let stderrBuf = '';

    const expectedIds = messages.filter((m) => m.id !== undefined).map((m) => m.id);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`api-anything mcp timed out; got ids [${[...responses.keys()].join(', ')}], stderr: ${stderrBuf}`));
    }, 10000);

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        rawLines.push(line);
        const parsed = JSON.parse(line);
        assert.equal(parsed.jsonrpc, '2.0', `Non-JSON-RPC message on stdout: ${line}`);
        if (parsed.id !== undefined) {
          responses.set(parsed.id, parsed);
        }
      }
      if (expectedIds.every((id) => responses.has(id))) {
        clearTimeout(timer);
        child.stdin.end();
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, responses, rawLines, stderr: stderrBuf });
    });

    for (const m of messages) {
      child.stdin.write(JSON.stringify(m) + '\n');
    }
  });
}

test('api-anything mcp stdio server: initialize, tools/list, inspect, build & verify', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-mcp-test-'));
  const outDir = path.join(tmpDir, 'compiled-shop');
  const server = createShop();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const liveBaseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', id: 3, method: 'ping' },
      { jsonrpc: '2.0', id: 4, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'api_anything_inspect_har', arguments: { harPath: DEMO_HAR } },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'api_anything_build_sdk', arguments: { harPath: DEMO_HAR, outDir, name: 'shop' } },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'api_anything_verify_sdk', arguments: { sdkDir: outDir, baseUrl: liveBaseUrl } },
      },
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'nonexistent_tool', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'unknown/method',
      },
    ];

    const { code, responses, rawLines } = await runMcpSession(messages, { SHOP_TOKEN: 'demo-token-123' });
    assert.equal(code, 0);
    assert.equal(rawLines.length, 9, 'notifications/initialized must not emit a response');

    assert.equal(responses.get(1).result.protocolVersion, '2024-11-05');
    assert.equal(responses.get(1).result.serverInfo.name, 'api-anything');
    assert.equal(responses.get(1).result.serverInfo.version, '0.1.2');
    assert.equal(responses.get(2).result.protocolVersion, '2025-06-18');
    assert.deepEqual(responses.get(3).result, {});

    const tools = responses.get(4).result.tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      ['api_anything_inspect_har', 'api_anything_build_sdk', 'api_anything_verify_sdk'],
    );

    // Inspect HAR verification & zero-secret check
    const inspectText = responses.get(5).result.content[0].text;
    assert.ok(!inspectText.includes('demo-token-123'), 'inspect tool must not leak bearer token');
    assert.ok(!inspectText.includes('SECRET-KEY-SHOULD-NOT-LEAK'), 'inspect tool must not leak sensitive query value');
    const inspectData = JSON.parse(inspectText);
    assert.equal(inspectData.totalRequests, 12);
    assert.equal(inspectData.apiCalls, 10);
    assert.equal(inspectData.endpointCount, 7);
    assert.equal(inspectData.readOnlyCount, 6);

    // Build SDK verification
    const buildText = responses.get(6).result.content[0].text;
    const buildData = JSON.parse(buildText);
    assert.equal(buildData.endpointCount, 7);
    assert.equal(buildData.fileCount, 12);
    for (const expectedFile of ['index.mjs', 'index.d.ts', 'client.py', 'mcp-server.mjs', 'openapi.json', 'SKILL.md']) {
      assert.ok(buildData.files.includes(expectedFile), `missing ${expectedFile} in build response`);
      const fullPath = path.join(outDir, expectedFile);
      assert.ok(fs.existsSync(fullPath), `${expectedFile} not written to disk`);
      const fileContent = fs.readFileSync(fullPath, 'utf8');
      assert.ok(!fileContent.includes('demo-token-123'), `${expectedFile} leaked token`);
      assert.ok(!fileContent.includes('SECRET-KEY-SHOULD-NOT-LEAK'), `${expectedFile} leaked api_key`);
    }

    // Verify SDK live verification
    const verifyData = JSON.parse(responses.get(7).result.content[0].text);
    assert.equal(verifyData.tested, 6);
    assert.equal(verifyData.passed, 6);
    assert.equal(verifyData.score, 1);

    // Error handling checks
    assert.equal(responses.get(8).result.isError, true);
    assert.equal(responses.get(9).error.code, -32601);
  } finally {
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('api-anything wizard works with piped stdin (inspect & build) and 0-arg non-TTY keeps help behavior', () => {
  // 1. 0 arguments in non-TTY subprocess MUST keep existing help/exit behavior
  const zeroArgs = spawnSync(process.execPath, [BIN], {
    cwd: ROOT,
    encoding: 'utf8',
    input: '',
  });
  assert.equal(zeroArgs.status, 0);
  assert.match(zeroArgs.stdout, /api-anything — any website/);
  assert.doesNotMatch(zeroArgs.stdout, /Select an option \[1-4\]/);

  // 2. Explicit `api-anything wizard` with piped stdin inspecting examples/demo-shop/shop.har
  const inspectRun = spawnSync(process.execPath, [BIN, 'wizard'], {
    cwd: ROOT,
    encoding: 'utf8',
    input: `3\n${DEMO_HAR}\n`,
  });
  assert.equal(inspectRun.status, 0, inspectRun.stderr);
  assert.match(inspectRun.stdout, /1\) Record a live website in Chromium & generate SDK \+ MCP server \(full pipeline\)/);
  assert.match(inspectRun.stdout, /2\) Compile an existing \.har network capture into TypeScript SDK \+ Python SDK \+ MCP \+ OpenAPI \(build\)/);
  assert.match(inspectRun.stdout, /3\) Inspect inferred REST\/GraphQL endpoints inside a \.har file \(inspect\)/);
  assert.match(inspectRun.stdout, /4\) Replay & verify generated read endpoints against the live server \(verify\)/);
  assert.match(inspectRun.stdout, /12 requests → 10 API calls → 7 endpoints/);
  assert.match(inspectRun.stdout, /listProducts/);
  assert.match(inspectRun.stdout, /getCategories/);
  assert.ok(!inspectRun.stdout.includes('demo-token-123'));
  assert.ok(!inspectRun.stdout.includes('SECRET-KEY-SHOULD-NOT-LEAK'));

  // 3. Explicit `api-anything wizard` with piped stdin building into a temp directory
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-wizard-test-'));
  const outDir = path.join(tmpDir, 'wizard-shop-api');
  try {
    const buildRun = spawnSync(process.execPath, [BIN, 'wizard'], {
      cwd: ROOT,
      encoding: 'utf8',
      input: `2\n${DEMO_HAR}\n${outDir}\n`,
    });
    assert.equal(buildRun.status, 0, buildRun.stderr);
    assert.match(buildRun.stdout, /wrote 12 files/);
    assert.ok(fs.existsSync(path.join(outDir, 'index.mjs')));
    assert.ok(fs.existsSync(path.join(outDir, 'client.py')));
    assert.ok(fs.existsSync(path.join(outDir, 'mcp-server.mjs')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.json MCP registry manifest is valid and matches v0.1.2', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8'));
  assert.equal(manifest.$schema, 'https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json');
  assert.equal(manifest.name, 'io.github.kim40404/api-anything');
  assert.equal(manifest.version, '0.1.2');
  assert.equal(manifest.repository.url, 'https://github.com/kim40404/api-anything');
  assert.equal(manifest.packages[0].registry_type, 'npm');
  assert.equal(manifest.packages[0].identifier, 'api-anything-cli');
  assert.equal(manifest.packages[0].version, '0.1.2');
  assert.equal(manifest.packages[0].transport.type, 'stdio');
  assert.deepEqual(manifest.packages[0].package_arguments, [{ type: 'positional', value: 'mcp' }]);
});
