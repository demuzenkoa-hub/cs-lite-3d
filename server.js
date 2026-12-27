
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 8080;
const htmlFile = path.join(__dirname, 'CS·Lite 3D.html');

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8'
    });
    return res.end(JSON.stringify({ status: 'ok' }));
  }

  fs.readFile(htmlFile, (err, data) => {
    if (err) {
      res.writeHead(500);
      return res.end('Game file not found');
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({
  server,
  maxPayload: 4096
});

const players = Object.create(null);

function broadcast(data) {
  const message = JSON.stringify(data);

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

wss.on('connection', ws => {
  const id = crypto.randomBytes(8).toString('hex');

  players[id] = Object.create(null);

  ws.send(JSON.stringify({
    t: 'hi',
    id,
    all: players
  }));

  ws.on('message', raw => {
    let msg;

    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (
      !msg ||
      msg.t !== 'p' ||
      !msg.d ||
      typeof msg.d !== 'object' ||
      Array.isArray(msg.d)
    ) return;

    for (const key of Object.keys(msg.d)) {
      if (
        key === '__proto__' ||
        key === 'constructor' ||
        key === 'prototype'
      ) continue;

      // Важно: null сохраняется, а не удаляется.
      // Иначе остальные игроки не узнают о выходе.
      players[id][key] = msg.d[key];
    }

    broadcast({
      t: 's',
      p: {
        [id]: players[id]
      }
    });
  });

  ws.on('close', () => {
    delete players[id];

    broadcast({
      t: 'l',
      id
    });
  });

  ws.on('error', err => {
    console.error('WebSocket error:', err.message);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('CS Lite 3D server started on port ' + PORT);
});
