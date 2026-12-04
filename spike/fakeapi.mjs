// Fake Anthropic endpoint: logs request bodies, returns 400 so the client stops.
import http from 'node:http'; import fs from 'node:fs';
const out = process.argv[2]; let n = 0;
http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
  fs.writeFileSync(`${out}/req-${n++}.txt`, req.method + ' ' + req.url + '\n' + b);
  res.writeHead(400, {'content-type': 'application/json'}); res.end('{"type":"error","error":{"type":"invalid_request_error","message":"spike fake"}}'); }); })
.listen(Number(process.argv[3]), '127.0.0.1');
