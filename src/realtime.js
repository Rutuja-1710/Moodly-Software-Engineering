// FR-13: live Co-Pin Rooms over Socket.IO. Updates are pushed to everyone in the room immediately.
// To run several API servers, add the Socket.IO Redis adapter (@socket.io/redis-adapter) as the SRS suggests.
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const config = require('./config');
const rooms = require('./services/rooms');

function initRealtime(httpServer) {
  const io = new Server(httpServer, { cors: { origin: config.corsOrigin } });

  io.use((socket, next) => {
    try {
      const p = jwt.verify(socket.handshake.auth?.token || '', config.jwtSecret);
      socket.data.userId = Number(p.sub);
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  // Wraps a handler so errors go back to the client instead of crashing the server.
  const safe = (fn) => async (payload, ack) => {
    try {
      const result = await fn(payload || {});
      if (typeof ack === 'function') ack({ ok: true, ...result });
    } catch (err) {
      const message = err.issues ? 'Invalid data' : err.status ? err.message : 'Server error';
      if (!err.status && !err.issues) console.error(err);
      if (typeof ack === 'function') ack({ ok: false, error: message });
    }
  };

  io.on('connection', (socket) => {
    const userId = socket.data.userId;
    const current = () => {
      if (!socket.data.roomId) throw Object.assign(new Error('Join a room first'), { status: 400 });
      return socket.data.roomId;
    };
    const broadcast = async (roomId, event, extra = {}) => {
      io.to(`room:${roomId}`).emit(event, { ...extra, ...(await rooms.roomState(roomId)) });
    };

    socket.on('room:join', safe(async ({ room_id }) => {
      const id = z.coerce.number().int().positive().parse(room_id);
      const room = await rooms.getRoom(id);
      await rooms.assertCanJoin(room, userId);
      const members = io.sockets.adapter.rooms.get(`room:${id}`);
      if (members && members.size >= config.limits.roomMaxParticipants && !members.has(socket.id)) {
        throw Object.assign(new Error('Room is full (20 people)'), { status: 409 });
      }
      socket.join(`room:${id}`);
      socket.data.roomId = id;
      socket.to(`room:${id}`).emit('room:presence', { user_id: userId, joined: true });
      return await rooms.roomState(id);
    }));

    socket.on('pin:add', safe(async ({ pin_id }) => {
      const id = current();
      const pinId = z.coerce.number().int().positive().parse(pin_id);
      await rooms.addPin(await rooms.getRoom(id), userId, pinId);
      await broadcast(id, 'room:update', { event: 'pin_added', pin_id: pinId, by: userId });
      return {};
    }));

    socket.on('reaction', safe(async ({ pin_id, emoji }) => {
      const id = current();
      const b = z.object({ pin_id: z.coerce.number().int().positive(), emoji: z.string().min(1).max(8) }).parse({ pin_id, emoji });
      await rooms.toggleReaction(await rooms.getRoom(id), userId, b.pin_id, b.emoji);
      await broadcast(id, 'room:update', { event: 'reaction', pin_id: b.pin_id, by: userId });
      return {};
    }));

    socket.on('vote', safe(async ({ pin_id }) => {
      const id = current();
      const pinId = z.coerce.number().int().positive().parse(pin_id);
      await rooms.toggleVote(await rooms.getRoom(id), userId, pinId);
      await broadcast(id, 'room:update', { event: 'vote', pin_id: pinId, by: userId });
      return {};
    }));

    socket.on('disconnect', () => {
      if (socket.data.roomId) socket.to(`room:${socket.data.roomId}`).emit('room:presence', { user_id: userId, joined: false });
    });
  });

  return io;
}

module.exports = { initRealtime };
