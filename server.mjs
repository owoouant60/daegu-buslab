import http from 'node:http';
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import simulation from './dist/simulation.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const share = process.argv.includes('--lan');
const portOption = process.argv.indexOf('--port');
const port = portOption === -1 ? 4173 : Number(process.argv[portOption + 1]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('포트 번호를 확인해 주세요.');
const interfaces = Object.entries(networkInterfaces())
  .flatMap(([name, addresses]) => (addresses ?? []).map(address => ({ name, ...address })))
  .filter(address => address.family === 'IPv4' && !address.internal && !address.address.startsWith('169.254.'));
const wifi = interfaces.find(address => /wi-fi|wireless|wlan|무선/i.test(address.name));
const address = wifi?.address ?? interfaces[0]?.address;
const localOrigin = 'http://127.0.0.1:' + port;
const lanOrigin = share && address ? 'http://' + address + ':' + port : '';
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/demand-data.js', ['demand-data.js', 'text/javascript; charset=utf-8']],
  ['/dispatch.js', ['dispatch.js', 'text/javascript; charset=utf-8']],
  ['/simulation.js', ['simulation.js', 'text/javascript; charset=utf-8']],
  ['/qr.js', ['qr.js', 'text/javascript; charset=utf-8']],
  ['/driver-scene.js', ['driver-scene.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/sw.js', ['sw.js', 'text/javascript; charset=utf-8']],
  ['/icon.png', ['icon.png', 'image/png']],
  ['/app.webmanifest', ['app.webmanifest', 'application/manifest+json']],
]);

let state = simulation.initialState(Date.now());
let version = 1;

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function snapshot() {
  return { version, state, origin: lanOrigin, now: Date.now() };
}

async function bodyJson(request) {
  const parts = [];
  let bytes = 0;
  for await (const part of request) {
    bytes += part.length;
    if (bytes > 4096) throw new Error('요청 내용이 너무 큽니다.');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, localOrigin);
  if (url.pathname === '/api/demo') {
    if (request.method === 'GET') return json(response, 200, snapshot());
    if (request.method !== 'POST') return json(response, 405, { error: '지원하지 않는 요청입니다.' });
    if (!request.headers['content-type']?.startsWith('application/json')) return json(response, 415, { error: '요청 형식을 확인해 주세요.' });
    const origin = request.headers.origin;
    if (origin && origin !== 'http://' + request.headers.host) return json(response, 403, { error: '같은 시연 주소에서 다시 열어 주세요.' });
    try {
      const action = await bodyJson(request);
      const result = simulation.transition(state, action);
      if (result.error) return json(response, 422, { error: result.error });
      if (result.state !== state) {
        state = result.state;
        version += 1;
      }
      return json(response, 200, snapshot());
    } catch {
      return json(response, 400, { error: '시연 요청을 읽을 수 없습니다.' });
    }
  }
  const asset = assets.get(url.pathname);
  if (!asset || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404);
    response.end();
    return;
  }
  try {
    const file = await readFile(path.join(root, asset[0]));
    response.writeHead(200, {
      'Content-Type': asset[1],
      'Content-Length': file.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : file);
  } catch {
    response.writeHead(500);
    response.end();
  }
});

server.listen(port, share ? '0.0.0.0' : '127.0.0.1', () => {
  console.log('Local: ' + localOrigin);
  if (lanOrigin) console.log('Phone: ' + lanOrigin + '/?mode=mobile&stop=' + simulation.stopId);
  for (const [index, trip] of simulation.trips.entries()) {
    console.log('Driver ' + (index + 1) + ': ' + (lanOrigin || localOrigin) + '/?mode=driver&vehicle=' + trip.id);
  }
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', localOrigin], { windowsHide: true }, error => {
      if (error) console.log('브라우저 주소창에서 ' + localOrigin + '을 열어 주세요.');
    });
  }
});
