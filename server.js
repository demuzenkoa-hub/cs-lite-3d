// Сервер игры: мультиплеер, аккаунты, друзья. Положи рядом cs-lite-3d.html: npm install ws && node server.js
const http=require('http'),fs=require('fs'),crypto=require('crypto'),{WebSocketServer}=require('ws'),PORT=process.env.PORT||8080;
const DB=(process.env.DATA_DIR||__dirname)+'/data.json';let db={acc:{}},dirty=0;
try{db=JSON.parse(fs.readFileSync(DB))}catch(e){if(e.code!=='ENOENT'){console.error('data.json повреждён',e);process.exit(1)}}
setInterval(()=>{if(!dirty)return;dirty=0;fs.writeFileSync(DB+'.tmp',JSON.stringify(db));fs.renameSync(DB+'.tmp',DB)},1500);
const hash=(p,s)=>crypto.scryptSync(p,s,32).toString('hex'),rnd=()=>crypto.randomBytes(24).toString('hex');
const get=id=>/^\d{8}$/.test(id)&&Object.hasOwn(db.acc,id)?db.acc[id]:null,byNick=n=>Object.keys(db.acc).find(i=>db.acc[i].nick.toLowerCase()===n.toLowerCase());
const tries=new Map(),limited=k=>{const t=Date.now(),a=(tries.get(k)||[]).filter(x=>t-x<3e5);a.push(t);tries.set(k,a);return a.length>10};
const seen={},friends=(a,b)=>a.add.includes(b.id)&&b.add.includes(a.id),pub=a=>({id:a.id,nick:a.nick,on:Date.now()-(seen[a.id]||0)<3e4});
function api(q,ip){const op=q.op,nick=String(q.nick||'').trim(),pass=String(q.pass||'');
 if(op==='reg'||op==='login'){
  if(limited(ip)||limited('n:'+nick.toLowerCase()))return{err:'Слишком много попыток, подожди 5 минут'};
  if(!/^[0-9A-Za-zА-Яа-яЁё_\- ]{2,12}$/.test(nick)||pass.length<6||pass.length>64)return{err:'Ник от 2 до 12 букв, пароль от 6 символов'};
  let id=byNick(nick);
  if(op==='reg'){if(id)return{err:'Ник занят'};do id=String(crypto.randomInt(1e7,1e8));while(get(id));const salt=rnd();db.acc[id]={id,nick,salt,hash:hash(pass,salt),tokens:[],add:[],msg:{},save:null}}
  const a=id&&db.acc[id];if(!a||a.hash!==hash(pass,a.salt))return{err:'Неверный ник или пароль'};
  const token=rnd();a.tokens=a.tokens.concat(token).slice(-5);dirty=1;return{id:a.id,nick:a.nick,token,save:a.save}}
 const me=get(String(q.id||''));if(!me||!me.tokens.includes(q.token))return{err:'auth'};seen[me.id]=Date.now();
 if(op==='sync'){if(q.save&&typeof q.save==='object'){me.save=q.save;dirty=1}return{ok:1}}
 if(op==='list'){const all=Object.values(db.acc);return{friends:all.filter(a=>friends(me,a)).map(pub),reqs:all.filter(a=>a.add.includes(me.id)&&!me.add.includes(a.id)).map(pub)}}
 const to=get(String(q.to||''));if(!to)return{err:'Игрок с таким ID не найден'};
 if(op==='find')return pub(to);
 if(op==='add'){if(to===me)return{err:'Это твой ID'};if(!me.add.includes(to.id)){if(me.add.length>=100)return{err:'Список друзей полон'};me.add.push(to.id);dirty=1}return{ok:friends(me,to)?'Вы теперь друзья':'Заявка отправлена'}}
 if(!friends(me,to))return{err:'Сначала станьте друзьями'};
 if(op==='send'){const t=String(q.text||'').trim().slice(0,200);if(t){for(const[x,y]of[[me,to],[to,me]])x.msg[y.id]=(x.msg[y.id]||[]).concat({f:me.id,t}).slice(-50);dirty=1}}
 return{msgs:me.msg[to.id]||[]}}
/* файл игры: cs-lite-3d.html, а если его нет, самый большой .html в папке или в подпапке */
const page=()=>{const exact=__dirname+'/cs-lite-3d.html';if(fs.existsSync(exact))return exact;const found=[],look=(d,deep)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=d+'/'+e.name;if(e.isDirectory()){if(deep&&e.name!=='node_modules'&&e.name[0]!=='.')look(p,0)}else if(/\.html?(\.txt)?$/i.test(e.name))found.push(p)}};look(__dirname,1);return found.sort((a,b)=>fs.statSync(b).size-fs.statSync(a).size)[0]};
const srv=http.createServer((q,r)=>{
 if(q.method==='POST'&&q.url==='/api'){const ip=String(q.headers['x-forwarded-for']||q.socket.remoteAddress).split(',').pop().trim();let b='';q.on('data',d=>{b+=d;if(b.length>3e5)q.destroy()});
  q.on('end',()=>{let o;try{o=api(JSON.parse(b),ip)}catch(e){o={err:'Плохой запрос'}}r.writeHead(200,{'Content-Type':'application/json'});r.end(JSON.stringify(o))});return}
 r.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});const f=page();if(!f)return r.end('<meta charset=utf-8>Нет файла игры. Рядом с server.js лежат: '+fs.readdirSync(__dirname).join(', ').replace(/[<&]/g,''));r.end(fs.readFileSync(f))});
const wss=new WebSocketServer({server:srv,maxPayload:8192}),all={};
/* приватные комнаты (sv начинается с x:) видят только те, кто в них */
const rm=id=>String((all[id]||{}).sv||''),priv=r=>r.startsWith('x:'),out=(c,o)=>c.readyState===1&&c.send(JSON.stringify(o));
const pick=f=>Object.fromEntries(Object.keys(all).filter(f).map(k=>[k,all[k]]));
wss.on('connection',ws=>{const id=ws.id=crypto.randomBytes(6).toString('hex');all[id]={};out(ws,{t:'hi',id,all:pick(k=>!priv(rm(k)))});
 ws.on('message',d=>{let j;try{j=JSON.parse(d)}catch(e){return}if(!j||j.t!=='p'||!j.d||typeof j.d!=='object')return;const was=rm(id);
  for(const k in j.d){if(k==='__proto__')continue;if(j.d[k]===null)delete all[id][k];else all[id][k]=j.d[k]}const now=rm(id);
  if(was!==now){wss.clients.forEach(c=>{if(c===ws)return;const r=rm(c.id);if(priv(was)&&r===was){out(c,{t:'l',id});out(ws,{t:'l',id:c.id})}else if(priv(now)&&!priv(was)&&r!==now)out(c,{t:'l',id})});out(ws,{t:'s',p:pick(k=>priv(now)?rm(k)===now:!priv(rm(k)))})}
  wss.clients.forEach(c=>{if(!priv(now)||rm(c.id)===now)out(c,{t:'s',p:{[id]:all[id]}})})});
 ws.on('close',()=>{const r=rm(id);delete all[id];wss.clients.forEach(c=>{if(!priv(r)||rm(c.id)===r)out(c,{t:'l',id})})})});
srv.listen(PORT,()=>console.log('Открой http://localhost:'+PORT));
