// Relay server for CST 3D VR multiplayer.
const http = require("http");
const { WebSocketServer } = require("ws");

const rooms = new Map(); // name -> { players: Map(id, socket), objects: Map(name, state) }
let nextId = 1;

const server = http.createServer((req, res) => res.end("VR relay is running\n"));
const wss = new WebSocketServer({ server, maxPayload: 4096 });

const numbers = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
const pose = (x) => (x && numbers(x.p, 3) && numbers(x.q, 4) ? { p: x.p, q: x.q } : null);

function send(socket, message) {
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
}
function broadcast(room, message, except) {
  for (const socket of room.players.values()) if (socket !== except) send(socket, message);
}

wss.on("connection", (socket) => {
  const id = nextId++;
  let room = null, roomName = "";
  socket.alive = true;
  socket.on("pong", () => (socket.alive = true));
  socket.on("error", () => {});

  socket.on("message", (data) => {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m) return;

    if (m.t === "join" && !room) {
      roomName = String(m.room || "lobby").slice(0, 32);
      room = rooms.get(roomName) || { players: new Map(), objects: new Map() };
      if (room.players.size >= 12) { room = null; return socket.close(1013, "Room full"); }
      rooms.set(roomName, room);
      send(socket, { t: "welcome", id, players: [...room.players.keys()], objects: Object.fromEntries(room.objects) });
      room.players.set(id, socket);
      return;
    }
    if (!room) return;

    if (m.t === "pose") {
      broadcast(room, { t: "pose", id, head: pose(m.head), left: pose(m.left), right: pose(m.right) }, socket);
      return;
    }

    if (typeof m.name !== "string" || !m.name || m.name.length > 64) return;
    let object = room.objects.get(m.name);
    if (!object) {
      if (room.objects.size >= 200) return;
      object = { owner: null, p: null, q: null };
      room.objects.set(m.name, object);
    }

    if (m.t === "grab") {
      // first come, first served
      if (object.owner === null || object.owner === id) {
        object.owner = id;
        broadcast(room, { t: "owner", name: m.name, owner: id });
      } else {
        send(socket, { t: "owner", name: m.name, owner: object.owner });
      }
    } else if (object.owner === id && m.t === "move" && pose(m)) {
      object.p = m.p;
      object.q = m.q;
      broadcast(room, { t: "move", name: m.name, p: m.p, q: m.q }, socket);
    } else if (object.owner === id && m.t === "release") {
      object.owner = null;
      broadcast(room, { t: "owner", name: m.name, owner: null });
    }
  });

  socket.on("close", () => {
    if (!room) return;
    room.players.delete(id);
    for (const [name, object] of room.objects) {
      if (object.owner === id) {
        object.owner = null;
        broadcast(room, { t: "owner", name, owner: null });
      }
    }
    broadcast(room, { t: "leave", id });
    if (!room.players.size) rooms.delete(roomName);
  });
});

// drop connections that silently died
setInterval(() => {
  for (const socket of wss.clients) {
    if (!socket.alive) { socket.terminate(); continue; }
    socket.alive = false;
    socket.ping();
  }
}, 30000);

const port = process.env.PORT || 3000;
server.listen(port, () => console.log("Listening on " + port));
