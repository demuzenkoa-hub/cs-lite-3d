// CS·Lite 3D — сервер: аккаунты, друзья, мультиплеер и приватные комнаты
// Установка: npm install ws
// Запуск: node server.js

const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const DB = (process.env.DATA_DIR || __dirname) + '/data.json';

let db = { acc: {} };
let dirty = false;

try {
  db = JSON.parse(fs.readFileSync(DB, 'utf8'));
  if (!db.acc || typeof db.acc !== 'object') db = { acc: {} };
} catch (e) {
  if (e.code !== 'ENOENT') {
    console.error('data.json повреждён:', e);
    process.exit(1);
  }
}

setInterval(() => {
  if (!dirty) return;
  try {
    fs.mkdirSync(require('path').dirname(DB), { recursive: true });
    fs.writeFileSync(DB + '.tmp', JSON.stringify(db));
    fs.renameSync(DB + '.tmp', DB);
    dirty = false;
  } catch (e) {
    console.error('Ошибка сохранения аккаунтов:', e);
  }
}, 1500);

const hash = (p, s) => crypto.scryptSync(p, s, 32).toString('hex');
const rnd = () => crypto.randomBytes(24).toString('hex');

const get = id =>
  /^\d{8}$/.test(id) && Object.hasOwn(db.acc, id)
    ? db.acc[id]
    : null;

const byNick = n =>
  Object.keys(db.acc).find(
    i => db.acc[i].nick.toLowerCase() === n.toLowerCase()
  );

const tries = new Map();

const limited = k => {
  const t = Date.now();
  const a = (tries.get(k) || []).filter(x => t - x < 300000);
  a.push(t);
  tries.set(k, a);
  return a.length > 10;
};

const seen = Object.create(null);

const friends = (a, b) =>
  Array.isArray(a.add) &&
  Array.isArray(b.add) &&
  a.add.includes(b.id) &&
  b.add.includes(a.id);

const pub = a => ({
  id: a.id,
  nick: a.nick,
  on: Date.now() - (seen[a.id] || 0) < 30000
});

// ---------------- АККАУНТЫ И ДРУЗЬЯ ----------------

function api(q, ip) {
  const op = q.op;
  const nick = String(q.nick || '').trim();
  const pass = String(q.pass || '');

  if (op === 'reg' || op === 'login') {
    if (
      limited(ip) ||
      limited('n:' + nick.toLowerCase())
    ) {
      return { err: 'Слишком много попыток, подожди 5 минут' };
    }

    if (
      !/^[0-9A-Za-zА-Яа-яЁё_\- ]{2,12}$/.test(nick) ||
      pass.length < 6 ||
      pass.length > 64
    ) {
      return { err: 'Ник от 2 до 12 букв, пароль от 6 символов' };
    }

    let id = byNick(nick);

    if (op === 'reg') {
      if (id) return { err: 'Ник занят' };

      do {
        id = String(crypto.randomInt(10000000, 100000000));
      } while (get(id));

      const salt = rnd();

      db.acc[id] = {
        id,
        nick,
        salt,
        hash: hash(pass, salt),
        tokens: [],
        add: [],
        msg: {},
        save: null
      };
    }

    const a = id && db.acc[id];

    if (!a || a.hash !== hash(pass, a.salt)) {
      return { err: 'Неверный ник или пароль' };
    }

    const token = rnd();
    a.tokens = a.tokens.concat(token).slice(-5);

    dirty = true;

    return {
      id: a.id,
      nick: a.nick,
      token,
      save: a.save
    };
  }

  const me = get(String(q.id || ''));

  if (
    !me ||
    !Array.isArray(me.tokens) ||
    !me.tokens.includes(String(q.token || ''))
  ) {
    return { err: 'auth' };
  }

  seen[me.id] = Date.now();

  if (op === 'sync') {
    if (q.save && typeof q.save === 'object') {
      me.save = q.save;
      dirty = true;
    }
    return { ok: 1 };
  }

  if (op === 'list') {
    const all = Object.values(db.acc);

    return {
      friends: all.filter(a => friends(me, a)).map(pub),
      reqs: all
        .filter(a =>
          Array.isArray(a.add) &&
          a.add.includes(me.id) &&
          !me.add.includes(a.id)
        )
        .map(pub)
    };
  }

  const to = get(String(q.to || ''));

  if (!to) {
    return { err: 'Игрок с таким ID не найден' };
  }

  if (op === 'find') return pub(to);

  if (op === 'add') {
    if (to === me) return { err: 'Это твой ID' };

    if (!me.add.includes(to.id)) {
      if (me.add.length >= 100) {
        return { err: 'Список друзей полон' };
      }

      me.add.push(to.id);
      dirty = true;
    }

    return {
      ok: friends(me, to)
        ? 'Вы теперь друзья'
        : 'Заявка отправлена'
    };
  }

  if (!friends(me, to)) {
    return { err: 'Сначала станьте друзьями' };
  }

  if (op === 'send') {
    const t = String(q.text || '').trim().slice(0, 200);

    if (t) {
      for (const [x, y] of [[me, to], [to, me]]) {
        if (!x.msg) x.msg = {};

        x.msg[y.id] = (x.msg[y.id] || [])
          .concat({ f: me.id, t })
          .slice(-50);
      }

      dirty = true;
    }
  }

  return { msgs: me.msg[to.id] || [] };
}

// ---------------- HTTP ----------------

const srv = http.createServer((q, r) => {
  if (q.method === 'POST' && q.url === '/api') {
    const ip = String(
      q.headers['x-forwarded-for'] || q.socket.remoteAddress
    ).split(',').pop().trim();

    let b = '';

    q.on('data', d => {
      b += d;

      if (b.length > 300000) {
        q.destroy();
      }
    });

    q.on('end', () => {
      let o;

      try {
        o = api(JSON.parse(b), ip);
      } catch (e) {
        o = { err: 'Плохой запрос' };
      }

      r.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8'
      });

      r.end(JSON.stringify(o));
    });

    return;
  }

  const htmlCandidates = [
    'cs-lite-3d.html',
    'CS·Lite 3D.html'
  ];

  const htmlFile = htmlCandidates
    .map(name => __dirname + '/' + name)
    .find(file => fs.existsSync(file));

  if (!htmlFile) {
    r.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8'
    });

    r.end(
      'Не найден HTML-файл игры. Ожидается cs-lite-3d.html или CS·Lite 3D.html'
    );

    return;
  }

  r.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8'
  });

  r.end(fs.readFileSync(htmlFile));
});

// ---------------- WEBSOCKET ----------------

const wss = new WebSocketServer({
  server: srv,
  maxPayload: 8192
});

const all = Object.create(null);
const sockets = new Map();
const rooms = new Map();
const roomBySocket = new Map();

const roomCode = () => {
  let c;

  do {
    c = crypto.randomBytes(3).toString('hex').toUpperCase();
  } while (rooms.has(c));

  return c;
};

const roomView = r => ({
  code: r.code,
  owner: r.owner,
  ownerName: r.ownerName,
  players: [...r.players.values()].map(x => ({
    id: x.id,
    nick: x.nick
  })),
  settings: r.settings
});

const roomSend = (r, o) => {
  const m = JSON.stringify(o);

  for (const [sock] of r.players) {
    if (sock.readyState === 1) sock.send(m);
  }
};

const leaveRoom = ws => {
  const code = roomBySocket.get(ws);
  const r = rooms.get(code);

  roomBySocket.delete(ws);

  if (!r) return;

  r.players.delete(ws);

  if (!r.players.size) {
    rooms.delete(code);
    return;
  }

  if (r.owner === sockets.get(ws)) {
    const first = r.players.values().next().value;

    r.owner = first.id;
    r.ownerAccountId = first.accountId;
    r.ownerName = first.nick;
  }

  roomSend(r, {
    t: 'room',
    room: roomView(r)
  });
};

const PRESENCE_KEYS = new Set([
  'mp', 'sv', 'hb', 'n', 'c', 'tm',
  'x', 'z', 'y', 'r', 'p', 'a', 'h',
  'w', 'sk', 'rk', 'ad', 'v', 'k', 'd',
  's', 'kf', 'ch', 'pb', 'df', 'st',
  'dr', 'pk', 'rid', 'pc'
]);

const send = o => {
  let m;

  try {
    m = JSON.stringify(o);
  } catch {
    return;
  }

  for (const c of wss.clients) {
    if (c.readyState === 1) c.send(m);
  }
};

const cleanPresence = d => {
  const out = Object.create(null);

  for (const k of Object.keys(d).slice(0, 40)) {
    if (!PRESENCE_KEYS.has(k)) continue;

    let v = d[k];

    if (v === null) {
      out[k] = null;
      continue;
    }

    try {
      const raw = JSON.stringify(v);

      if (raw === undefined || raw.length > 5000) continue;

      v = JSON.parse(raw);
    } catch {
      continue;
    }

    if (k === 'rid') {
      v = String(v).replace(/[^A-Z0-9]/g, '').slice(0, 6);
    }

    if (
      k === 'pc' &&
      (!v || typeof v !== 'object' || Array.isArray(v))
    ) {
      continue;
    }

    if (k === 'n') {
      v = String(v)
        .replace(/[^0-9A-Za-zА-Яа-яЁё_ -]/g, '')
        .slice(0, 12);
    }

    if (k === 'tm' && v !== 'CT' && v !== 'T') continue;

    if (k === 'sv') {
      v = Math.max(1, Math.min(4, Number(v) | 0));
    }

    if (['x', 'z', 'y', 'r', 'p'].includes(k)) {
      v = Number(v);

      if (!Number.isFinite(v)) continue;

      v = Math.max(-10000, Math.min(10000, v));
    }

    if (['a', 'ad'].includes(k)) {
      v = v ? 1 : 0;
    }

    if (['h', 'k', 'd', 'rk', 'w', 'hb', 'df'].includes(k)) {
      v = Number(v);

      if (!Number.isFinite(v)) continue;

      v = Math.max(0, Math.min(1e9, v));
    }

    out[k] = v;
  }

  return out;
};

// ---------------- ПОДКЛЮЧЕНИЕ ИГРОКА ----------------

wss.on('connection', ws => {
  const id = crypto.randomBytes(8).toString('hex');

  all[id] = Object.create(null);
  sockets.set(ws, id);

  ws.lastSeen = Date.now();
  ws.accountId = null;

  ws.send(JSON.stringify({
    t: 'hi',
    id,
    all
  }));

  ws.on('message', raw => {
    ws.lastSeen = Date.now();

    let j;

    try {
      j = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!j || typeof j !== 'object') return;

    // Подтверждение аккаунта
    if (j.t === 'room_auth') {
      const a = get(String(j.id || ''));

      if (
        !a ||
        !Array.isArray(a.tokens) ||
        !a.tokens.includes(String(j.token || ''))
      ) {
        ws.send(JSON.stringify({
          t: 'room_auth_error',
          message: 'Не удалось подтвердить аккаунт. Войди заново.'
        }));

        return;
      }

      ws.accountId = a.id;

      ws.send(JSON.stringify({
        t: 'room_auth_ok'
      }));

      return;
    }

    // Создание приватной комнаты
    if (j.t === 'room_create') {
      if (!ws.accountId) {
        ws.send(JSON.stringify({
          t: 'room_error',
          message: 'Для создания комнаты войди в аккаунт'
        }));

        return;
      }

      leaveRoom(ws);

      const code = roomCode();

      const nick = String(j.nick || 'Игрок')
        .replace(/[^0-9A-Za-zА-Яа-яЁё_ -]/g, '')
        .slice(0, 12) || 'Игрок';

      const settings = {
        map: 0,
        mode: 'normal',
        bots: true,

        ct: {
          hp: 100,
          jump: 6,
          speed: 1,
          damage: 1
        },

        t: {
          hp: 100,
          jump: 6,
          speed: 1,
          damage: 1
        }
      };

      const r = {
        code,
        owner: id,
        ownerAccountId: ws.accountId,
        ownerName: nick,
        players: new Map([
          [ws, {
            id,
            nick,
            accountId: ws.accountId
          }]
        ]),
        settings
      };

      rooms.set(code, r);
      roomBySocket.set(ws, code);

      ws.send(JSON.stringify({
        t: 'room_created',
        room: roomView(r)
      }));

      return;
    }

    // Вход в приватную комнату
    if (j.t === 'room_join') {
      if (!ws.accountId) {
        ws.send(JSON.stringify({
          t: 'room_error',
          message: 'Для входа в комнату войди в аккаунт'
        }));

        return;
      }

      const code = String(j.code || '').trim().toUpperCase();
      const r = rooms.get(code);

      if (!r) {
        ws.send(JSON.stringify({
          t: 'room_error',
          message: 'Комната не найдена'
        }));

        return;
      }

      // Если игрок уже находится в этой комнате — не удаляем её.
      if (roomBySocket.get(ws) === code) {
        ws.send(JSON.stringify({
          t: 'room_joined',
          room: roomView(r)
        }));

        return;
      }

      const ownerAcc = get(r.ownerAccountId);
      const joinAcc = get(ws.accountId);

      if (
        r.ownerAccountId !== ws.accountId &&
        (
          !ownerAcc ||
          !joinAcc ||
          !friends(ownerAcc, joinAcc)
        )
      ) {
        ws.send(JSON.stringify({
          t: 'room_error',
          message: 'В эту комнату могут входить только друзья создателя'
        }));

        return;
      }

      if (r.players.size >= 8) {
        ws.send(JSON.stringify({
          t: 'room_error',
          message: 'Комната заполнена'
        }));

        return;
      }

      leaveRoom(ws);

      const nick = String(j.nick || 'Игрок')
        .replace(/[^0-9A-Za-zА-Яа-яЁё_ -]/g, '')
        .slice(0, 12) || 'Игрок';

      r.players.set(ws, {
        id,
        nick,
        accountId: ws.accountId
      });

      roomBySocket.set(ws, code);

      roomSend(r, {
        t: 'room',
        room: roomView(r)
      });

      ws.send(JSON.stringify({
        t: 'room_joined',
        room: roomView(r)
      }));

      return;
    }

    // Выход из комнаты
    if (j.t === 'room_leave') {
      leaveRoom(ws);

      ws.send(JSON.stringify({
        t: 'room_left'
      }));

      return;
    }

    // Настройки комнаты — только создатель
    if (j.t === 'room_config') {
      const r = rooms.get(roomBySocket.get(ws));

      if (!r || r.owner !== id) {
        ws.send(JSON.stringify({
          t: 'room_error',
          message: 'Только создатель комнаты может менять настройки'
        }));

        return;
      }

      const v = j.settings || {};

      const num = (x, d, min, max) =>
        Math.max(
          min,
          Math.min(max, Number.isFinite(+x) ? +x : d)
        );

      if (v.map !== undefined) {
        r.settings.map = num(v.map, 0, 0, 50) | 0;
      }

      if (v.mode !== undefined) {
        r.settings.mode = v.mode === 'ffa' ? 'ffa' : 'normal';
      }

      if (v.bots !== undefined) {
        r.settings.bots = !!v.bots;
      }

      for (const team of ['ct', 't']) {
        if (v[team] && typeof v[team] === 'object') {
          r.settings[team] = {
            hp: num(v[team].hp, 100, 1, 500) | 0,
            jump: num(v[team].jump, 6, 1, 20),
            speed: num(v[team].speed, 1, 0.25, 3),
            damage: num(v[team].damage, 1, 0.25, 3)
          };
        }
      }

      const view = roomView(r);

      // Обновление у всех игроков комнаты
      roomSend(r, {
        t: 'room',
        room: view
      });

      // Отдельный ответ создателю — HTML его ожидает
      ws.send(JSON.stringify({
        t: 'room_updated',
        room: view
      }));

      return;
    }

    // Получение состояния комнаты
    if (j.t === 'room_get') {
      const r = rooms.get(roomBySocket.get(ws));

      ws.send(JSON.stringify({
        t: 'room_snapshot',
        room: r ? roomView(r) : null
      }));

      return;
    }

    // Обычная передача состояния игроков
    if (
      j.t !== 'p' ||
      !j.d ||
      typeof j.d !== 'object' ||
      Array.isArray(j.d)
    ) {
      return;
    }

    const patch = cleanPresence(j.d);

    for (const k of Object.keys(patch)) {
      if (patch[k] === null) {
        delete all[id][k];
      } else {
        all[id][k] = patch[k];
      }
    }

    send({
      t: 's',
      p: {
        [id]: all[id]
      }
    });
  });

  ws.on('pong', () => {
    ws.lastSeen = Date.now();
  });

  ws.on('close', () => {
    leaveRoom(ws);

    const pid = sockets.get(ws);
    sockets.delete(ws);

    if (pid && all[pid]) {
      delete all[pid];

      send({
        t: 'l',
        id: pid
      });
    }
  });

  ws.on('error', () => {});
});

// ---------------- ПРОВЕРКА СОЕДИНЕНИЙ ----------------

const heartbeat = setInterval(() => {
  const now = Date.now();

  for (const ws of wss.clients) {
    if (now - (ws.lastSeen || now) > 45000) {
      ws.terminate();
      continue;
    }

    if (ws.readyState === 1) {
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }
}, 15000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

srv.listen(PORT, () => {
  console.log('CS·Lite 3D запущена на порту ' + PORT);
});