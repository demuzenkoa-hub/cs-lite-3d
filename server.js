const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;

const htmlFile = path.join(__dirname, 'CS·Lite 3D.html');

const srv = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8'
  });
  res.end(fs.readFileSync(htmlFile));
});

const wss = new WebSocketServer({
  server: srv,
  maxPayload: 4096
});

const all = {};

const send = (o) => {
  const m = JSON.stringify(o);
  wss.clients.forEach(c => {
    if (c.readyState === 1) c.send(m);
  });
};

wss.on('connection', ws => {
  const id = Math.random().toString(36).slice(2, 10);
  all[id] = {};

  ws.send(JSON.stringify({ t: 'hi', id, all }));

  ws.on('message', d => {
    let j;
    try {
      j = JSON.parse(d);
    } catch (e) {
      return;
    }

    if (!j || j.t !== 'p' || !j.d ||
        typeof j.d !== 'object') return;

    for (const k in j.d) {
      if (k === '__proto__') continue;
      if (j.d[k] === null) delete all[id][k];
      else all[id][k] = j.d[k];
    }

    send({ t: 's', p: { [id]: all[id] } });
  });

  ws.on('close', () => {
    delete all[id];
    send({ t: 'l', id });
  });
});

srv.listen(PORT, '0.0.0.0', () => {
  console.log('Server started on port ' + PORT);
});
