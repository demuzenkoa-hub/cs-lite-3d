
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const HTML = path.join(__dirname, 'CS·Lite 3D.html');
const DB = path.join(process.env.DATA_DIR || __dirname, 'data.json');

let db = { acc: {} };
let dirty = 0;

try {
    db = JSON.parse(fs.readFileSync(DB, 'utf8'));
    if (!db || typeof db !== 'object' || !db.acc) {
        throw new Error('Неверная структура data.json');
    }
} catch (e) {
    if (e.code !== 'ENOENT') {
        console.error('Ошибка загрузки базы:', e);
        if (e.code !== undefined) process.exit(1);
    }
    db = { acc: {} };
}

setInterval(() => {
    if (!dirty) return;

    try {
        fs.writeFileSync(DB + '.tmp', JSON.stringify(db));
        fs.renameSync(DB + '.tmp', DB);
        dirty = 0;
    } catch (e) {
        console.error('Ошибка сохранения базы:', e);
    }
}, 1500);

const hash = (p, s) =>
    crypto.scryptSync(p, s, 32).toString('hex');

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
    const a = (tries.get(k) || []).filter(x => t - x < 3e5);
    a.push(t);
    tries.set(k, a);
    return a.length > 10;
};

const seen = {};

const friends = (a, b) =>
    a.add.includes(b.id) && b.add.includes(a.id);

const pub = a => ({
    id: a.id,
    nick: a.nick,
    on: Date.now() - (seen[a.id] || 0) < 3e4
});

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
            return {
                err: 'Ник от 2 до 12 букв, пароль от 6 символов'
            };
        }

        let id = byNick(nick);

        if (op === 'reg') {
            if (id) return { err: 'Ник занят' };

            do {
                id = String(crypto.randomInt(1e7, 1e8));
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
        dirty = 1;

        return {
            id: a.id,
            nick: a.nick,
            token,
            save: a.save
        };
    }

    const me = get(String(q.id || ''));

    if (!me || !me.tokens.includes(q.token)) {
        return { err: 'auth' };
    }

    seen[me.id] = Date.now();

    if (op === 'sync') {
        if (q.save && typeof q.save === 'object') {
            me.save = q.save;
            dirty = 1;
        }

        return { ok: 1 };
    }

    if (op === 'list') {
        const all = Object.values(db.acc);

        return {
            friends: all.filter(a => friends(me, a)).map(pub),
            reqs: all.filter(
                a => a.add.includes(me.id) && !me.add.includes(a.id)
            ).map(pub)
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
            dirty = 1;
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
                x.msg[y.id] = (x.msg[y.id] || [])
                    .concat({ f: me.id, t })
                    .slice(-50);
            }

            dirty = 1;
        }
    }

    return { msgs: me.msg[to.id] || [] };
}

const srv = http.createServer((q, r) => {
    if (q.method === 'POST' && q.url === '/api') {
        const ip = String(
            q.headers['x-forwarded-for'] || q.socket.remoteAddress
        ).split(',').pop().trim();

        let b = '';

        q.on('data', d => {
            b += d;

            if (b.length > 3e5) {
                r.writeHead(413);
                r.end('Request too large');
                q.destroy();
            }
        });

        q.on('end', () => {
            if (r.destroyed) return;

            let o;

            try {
                o = api(JSON.parse(b), ip);
            } catch (e) {
                console.error('API error:', e);
                o = { err: 'Плохой запрос' };
            }

            r.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8'
            });

            r.end(JSON.stringify(o));
        });

        return;
    }

    if (q.method !== 'GET' && q.method !== 'HEAD') {
        r.writeHead(405);
        r.end('Method not allowed');
        return;
    }

    try {
        const html = fs.readFileSync(HTML);

        r.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8'
        });

        if (q.method === 'HEAD') {
            r.end();
        } else {
            r.end(html);
        }
    } catch (e) {
        console.error('HTML error:', e);

        r.writeHead(500, {
            'Content-Type': 'text/plain; charset=utf-8'
        });

        r.end('Не удалось загрузить HTML игры');
    }
});

const wss = new WebSocketServer({
    server: srv,
    maxPayload: 8192
});

const all = {};

const send = o => {
    const m = JSON.stringify(o);

    wss.clients.forEach(c => {
        if (c.readyState === 1) c.send(m);
    });
};

wss.on('connection', ws => {
    const id = Math.random().toString(36).slice(2, 10);

    all[id] = {};

    ws.send(JSON.stringify({
        t: 'hi',
        id,
        all
    }));

    ws.on('message', d => {
        let j;

        try {
            j = JSON.parse(d);
        } catch (e) {
            return;
        }

        if (!j || j.t !== 'p' || !j.d || typeof j.d !== 'object') {
            return;
        }

        for (const k in j.d) {
            if (k === '__proto__') continue;

            if (j.d[k] === null) {
                delete all[id][k];
            } else {
                all[id][k] = j.d[k];
            }
        }

        send({
            t: 's',
            p: { [id]: all[id] }
        });
    });

    ws.on('close', () => {
        delete all[id];
        send({ t: 'l', id });
    });

    ws.on('error', e => {
        console.error('WebSocket error:', e.message);
    });
});

srv.on('error', e => {
    console.error('Server error:', e);
});

srv.listen(PORT, () => {
    console.log('CS Lite 3D запущена на порту ' + PORT);
});
