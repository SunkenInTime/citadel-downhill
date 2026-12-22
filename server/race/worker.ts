// The race room. It owns who is in the room, when the race starts, which bridge fell first and the
// finishing order. Every bike is simulated on its rider's own machine and relayed from here.
import { DurableObject } from 'cloudflare:workers';
import {
  CLOSE_MS, COUNTDOWN_MS, MAX_RIDERS, MIN_FIELD, POSE_BYTES, PROTOCOL, READY_MS, cleanName, isCode, newCode,
  type Racer, type Result, type ToClient, type ToServer,
} from '../../src/net/protocol';

interface Env {
  ROOMS: DurableObjectNamespace<RaceRoom>;
  ORIGINS: string;
  /** New connections and lookups per address. */
  LIMIT: RateLimit;
  /** Tests shorten this so they need not sit through a race. */
  FASTEST?: string;
  READY_MS?: string;
}
interface Seat { slot: number; name: string; ready: boolean; racing: boolean; ran: boolean; joined: number }
/** Saved so a room that sleeps between messages wakes up knowing whether a race is on. */
interface Race { startAt: number; closeAt: number; bots: { slot: number; name: string }[]; falls: Record<number, number>; results: Result[] }

const BOTS = ['Marta', 'Oskar', 'Ines', 'Bruno', 'Freja', 'Tomas', 'Livia'];
/** Nobody can finish 1.6 km faster than this (s). */
const FASTEST = 35;
/** A race with nobody crossing the line ends here. */
const LONGEST_MS = 240_000;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url), origin = req.headers.get('Origin');
    if (origin && !env.ORIGINS.split(',').some(o => o === '*' || o === origin)) return new Response('Origin not allowed', { status: 403 });
    const path = url.pathname.replace(/^\/api\/race/, '');
    const code = path.slice(1).toUpperCase(), quick = path === '/quick';
    if (!quick && !isCode(code)) return new Response('No such room', { status: 404 });
    if (!(await env.LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') ?? 'local' })).success) return new Response('Too many tries. Wait a minute.', { status: 429 });
    if (quick) {
      const open = await env.ROOMS.get(env.ROOMS.idFromName('matchmaker')).findSeat();
      return Response.json({ code: open }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class RaceRoom extends DurableObject<Env> {
  private race: Race | null = null;
  private last: Result[] | null = null;
  private code = '';
  /** When the lobby stops waiting for riders who are not ready. */
  private goAt: number | null = null;
  /** Matchmaker only: when it last sent somebody to the open room. */
  private sent: number[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      this.race = await ctx.storage.get<Race>('race') ?? null;
      this.last = await ctx.storage.get<Result[]>('last') ?? null;
      this.code = await ctx.storage.get<string>('code') ?? '';
      this.goAt = await ctx.storage.get<number>('goAt') ?? null;
    });
  }

  /** Fill one public room at a time, and move on once it is full or its riders have set off. */
  findSeat() { return this.ctx.blockConcurrencyWhile(() => this.pickSeat()); }
  private async pickSeat() {
    const now = Date.now(), since = now - 5000;
    let code = await this.ctx.storage.get<string>('open');
    this.sent = this.sent.filter(at => at > since);
    if (code) {
      const { riders, recent, racing } = await this.env.ROOMS.get(this.env.ROOMS.idFromName(code)).status(since);
      const coming = Math.max(0, this.sent.length - recent);
      // Somebody sent a moment ago may still be connecting, so an empty room is not yet an abandoned one.
      if (racing || riders + coming >= MAX_RIDERS || (!riders && !coming)) code = undefined;
    }
    if (!code) {
      code = newCode();
      this.sent = [];
      await this.ctx.storage.put('open', code);
    }
    this.sent.push(now);
    return code;
  }
  /** `recent` is how many arrived after `since`: seats the matchmaker need no longer hold. */
  status(since: number) {
    const all = this.seated();
    return { riders: all.length, recent: all.filter(p => p.seat.joined > since).length, racing: !!this.race };
  }

  async fetch(req: Request) {
    const code = new URL(req.url).pathname.split('/').pop()!.toUpperCase();
    if (this.code !== code) { this.code = code; await this.ctx.storage.put('code', code); }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  private seat(ws: WebSocket) { return ws.deserializeAttachment() as Seat | null; }
  private seated(except?: WebSocket) {
    return this.ctx.getWebSockets().filter(ws => ws !== except && ws.readyState === WebSocket.OPEN)
      .flatMap(ws => { const seat = this.seat(ws); return seat ? [{ ws, seat }] : []; })
      .sort((a, b) => a.seat.slot - b.seat.slot);
  }
  private send(ws: WebSocket, m: ToClient) { try { ws.send(JSON.stringify(m)); } catch { /* it is closing */ } }
  private cast(m: ToClient) { for (const { ws } of this.seated()) this.send(ws, m); }

  private announce(except?: WebSocket) {
    const all = this.seated(except);
    const racers: Racer[] = all.map(({ seat }) => ({ ...seat, bot: false }));
    for (const b of this.race?.bots ?? []) racers.push({ ...b, bot: true, ready: true, racing: true, ran: false });
    const host = this.host(all);
    for (const { ws, seat } of all) {
      this.send(ws, { t: 'room', code: this.code, you: seat.slot, host, racers, startAt: this.race?.startAt ?? null, goAt: this.goAt, results: this.last });
    }
  }
  /** The first seated rider in the race also rides the bots. */
  private host(all = this.seated()) {
    return (all.find(p => p.seat.racing) ?? all[0])?.seat.slot ?? -1;
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const seat = this.seat(ws);
    if (typeof data !== 'string') {
      if (!seat || !this.race || data.byteLength !== POSE_BYTES) return;
      const slot = new Uint8Array(data)[0];
      if (!this.speaksFor(seat, slot)) return;
      for (const p of this.seated(ws)) try { p.ws.send(data); } catch { /* it is closing */ }
      return;
    }
    let m: ToServer;
    try { m = JSON.parse(data) as ToServer; } catch { return; }
    if (m?.t === 'ping') { this.send(ws, { t: 'pong', c: Number(m.c), s: Date.now() }); return; }
    if (m?.t === 'hello') {
      if (seat) return;
      if (m.v !== PROTOCOL) { this.send(ws, { t: 'stale' }); ws.close(4000, 'Out of date'); return; }
      const taken = new Set([...this.seated().map(p => p.seat.slot), ...(this.race?.bots ?? []).map(b => b.slot)]);
      const slot = Array.from({ length: MAX_RIDERS }, (_, i) => i).find(i => !taken.has(i));
      if (slot === undefined) { this.send(ws, { t: 'full' }); ws.close(4001, 'Full'); return; }
      ws.serializeAttachment({ slot, name: cleanName(m.name), ready: false, racing: false, ran: false, joined: Date.now() } satisfies Seat);
      for (const [i, at] of Object.entries(this.race?.falls ?? {})) this.send(ws, { t: 'fall', i: Number(i), at });
      this.announce();
      return;
    }
    if (!seat) return;
    if (m.t === 'name') {
      ws.serializeAttachment({ ...seat, name: cleanName(m.name) });
      this.announce();
    } else if (m.t === 'ready' && !this.race) {
      ws.serializeAttachment({ ...seat, ready: m.on === true });
      const all = this.seated();
      if (all.every(p => p.seat.ready)) await this.go();
      else await this.hold(all.some(p => p.seat.ready));
      this.announce();
    } else if (m.t === 'fall' && this.race && seat.racing) {
      const t = (Date.now() - this.race.startAt) / 1000, i = m.i;
      // The earliest touch wins. Reject times from the future, or older than the slowest connection.
      if (!Number.isInteger(i) || i < 0 || i > 31 || !(m.at > t - 2 && m.at < t + 0.5) || m.at >= (this.race.falls[i] ?? Infinity)) return;
      this.race.falls[i] = m.at;
      this.cast({ t: 'fall', i, at: m.at });
      await this.ctx.storage.put('race', this.race);
    } else if (m.t === 'finish' && this.race && seat.racing) {
      const race = this.race, t = (Date.now() - race.startAt) / 1000;
      if (!this.speaksFor(seat, m.slot) || race.results.some(r => r.slot === m.slot)) return;
      if (!(m.time >= Number(this.env.FASTEST ?? FASTEST) && m.time < t + 0.5 && m.time > t - 3)) return;
      const bot = race.bots.find(b => b.slot === m.slot);
      race.results.push({ slot: m.slot, name: bot?.name ?? seat.name, bot: !!bot, time: m.time });
      race.results.sort((a, b) => a.time! - b.time!);
      this.cast({ t: 'finish', slot: m.slot, order: race.results.map(r => r.slot) });
      if (race.results.length === 1) race.closeAt = Date.now() + CLOSE_MS;
      await this.ctx.storage.put('race', race);
      await this.ctx.storage.setAlarm(race.closeAt);
      await this.closeIfDone();
    }
  }

  private speaksFor(seat: Seat, slot: number) {
    return seat.racing && (slot === seat.slot || (this.host() === seat.slot && !!this.race?.bots.some(b => b.slot === slot)));
  }

  /** Start or stop the clock on riders who are not ready. */
  private async hold(on: boolean) {
    if (on === (this.goAt !== null)) return;
    this.goAt = on ? Date.now() + Number(this.env.READY_MS ?? READY_MS) : null;
    if (this.goAt) { await this.ctx.storage.put('goAt', this.goAt); await this.ctx.storage.setAlarm(this.goAt); }
    else { await this.ctx.storage.delete('goAt'); await this.ctx.storage.deleteAlarm(); }
  }

  /** Leave with everyone who is ready. The rest keep their seats for the next race. */
  private async go() {
    await this.hold(false);
    const all = this.seated(), riders = all.filter(p => p.seat.ready).length;
    if (!riders) return;
    const free = Array.from({ length: MAX_RIDERS }, (_, i) => i).filter(i => !all.some(p => p.seat.slot === i));
    const bots = free.slice(0, Math.max(0, MIN_FIELD - riders)).map((slot, k) => ({ slot, name: BOTS[k] }));
    const startAt = Date.now() + COUNTDOWN_MS;
    this.race = { startAt, closeAt: startAt + LONGEST_MS, bots, falls: {}, results: [] };
    this.last = null;
    for (const { ws, seat } of all) ws.serializeAttachment({ ...seat, ready: false, racing: seat.ready, ran: false });
    await this.ctx.storage.put('race', this.race);
    await this.ctx.storage.delete('last');
    await this.ctx.storage.setAlarm(this.race.closeAt);
  }

  /** The race is over once every person still riding is home. Nobody waits around for a bot. */
  private async closeIfDone(except?: WebSocket) {
    if (!this.race) return;
    const done = new Set(this.race.results.map(r => r.slot));
    if (this.seated(except).some(p => p.seat.racing && !done.has(p.seat.slot))) return;
    await this.finish(except);
  }

  private async finish(except?: WebSocket) {
    const race = this.race;
    if (!race) return;
    const done = new Set(race.results.map(r => r.slot));
    const rest: Result[] = this.seated(except).filter(p => p.seat.racing && !done.has(p.seat.slot)).map(p => ({ slot: p.seat.slot, name: p.seat.name, bot: false, time: null }));
    for (const b of race.bots) if (!done.has(b.slot)) rest.push({ ...b, bot: true, time: null });
    this.last = [...race.results, ...rest];
    this.race = null;
    for (const { ws, seat } of this.seated(except)) ws.serializeAttachment({ ...seat, ready: false, racing: false, ran: seat.racing });
    await this.ctx.storage.delete('race');
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.put('last', this.last);
    this.announce(except);
  }

  async alarm() {
    if (this.race) await this.finish();
    else if (this.goAt !== null) { await this.go(); this.announce(); }
  }

  private async leave(ws: WebSocket) {
    if (!this.seat(ws)) return;
    ws.serializeAttachment(null);
    const all = this.seated(ws);
    if (!all.length) {
      this.race = this.last = this.goAt = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.code = '';
      return;
    }
    if (this.race) await this.closeIfDone(ws);
    // The one rider everybody was waiting for has gone.
    else if (all.every(p => p.seat.ready)) await this.go();
    else await this.hold(all.some(p => p.seat.ready));
    this.announce(ws);
  }
  async webSocketClose(ws: WebSocket) { await this.leave(ws); }
  async webSocketError(ws: WebSocket) { await this.leave(ws); }
}
