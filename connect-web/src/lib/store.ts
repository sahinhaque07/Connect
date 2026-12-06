'use client'
// Data layer backed by Supabase (database + login + photo storage + live updates).
// Screens still read everything through useDB() and change things through actions.*,
// exactly like the old localStorage version, so they did not need to change.
import { useSyncExternalStore } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from './supabase'

export type Highlight = { id: string; title: string; img: string }
export type User = { id: string; username: string; name: string; bio: string; follows: string[]; highlights?: Highlight[]; avatar?: string; welcomed?: boolean }
export type Post = { id: string; by: string; cap: string; imgs: string[]; t: number; likes: string[]; saved?: string[]; loc?: string; shares?: number; comments?: { id: string; by: string; body: string; t: number }[] }
export type Story = { id: string; by: string; img: string; t: number; seen: string[] }
export type Msg = { id: string; from: string; to: string; body: string; t: number; hid?: string[] }
export type Notif = { id: string; type: 'like' | 'comment' | 'follow'; by: string; to: string; post?: string; body?: string; t: number; read?: boolean }
type DB = { users: User[]; posts: Post[]; stories: Story[]; msgs: Msg[]; notifs: Notif[]; me: string | null }

const empty: DB = { users: [], posts: [], stories: [], msgs: [], notifs: [], me: null }
let db: DB = empty
let booted = false // true once we know whether someone is logged in
const subs = new Set<() => void>()
const emit = () => subs.forEach(s => s())
const setDB = (next: DB) => { db = next; emit() }
const uid = () => Math.random().toString(36).slice(2, 10)
const isTmp = (id: string) => id.startsWith('tmp_')

// Instant on-screen change (the real save happens in the background, then we re-sync).
function edit(f: (d: DB) => void) {
  const d = structuredClone(db); f(d); setDB(d)
}

// ---------- Photo links ----------
// 'avatars' is a public bucket. 'posts' and 'stories' are private, so they need temporary signed links.
const avatarUrl = (path: string) => supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl
const signed = new Map<string, { url: string; exp: number }>()
async function signAll(bucket: 'posts' | 'stories', paths: string[]) {
  const now = Date.now()
  const need = [...new Set(paths)].filter(p => { const c = signed.get(`${bucket}:${p}`); return !c || c.exp < now + 5 * 60e3 })
  for (let i = 0; i < need.length; i += 100) {
    const { data } = await supabase.storage.from(bucket).createSignedUrls(need.slice(i, i + 100), 3600)
    data?.forEach(d => { if (d.path && d.signedUrl) signed.set(`${bucket}:${d.path}`, { url: d.signedUrl, exp: now + 3600e3 }) })
  }
  return (p: string) => signed.get(`${bucket}:${p}`)?.url ?? ''
}

// ---------- Loading everything this person is allowed to see ----------
const convByPeer = new Map<string, string>() // other person's id -> conversation id
const pending = new Set<string>() // temporary ids of things still being saved
let gen = 0

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
function must<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message)
  return (r.data ?? []) as T
}

async function refresh() {
  const g = ++gen
  const { data: sess } = await supabase.auth.getSession()
  const me = sess.session?.user.id
  if (!me) { if (g === gen) setDB(empty); return }

  const [pr, fo, po, sa, st, hi, cm, ms, hd, no] = await Promise.all([
    supabase.from('profiles').select('user_id, username, display_name, bio, avatar_path'),
    supabase.from('follows').select('follower_id, followed_id').eq('status', 'accepted'),
    supabase.from('posts').select('id, author_id, caption, location, created_at, post_media(storage_path, sort_order), likes(user_id), comments(id, author_id, body, created_at)').order('created_at', { ascending: false }).limit(200),
    supabase.from('saved_posts').select('post_id').eq('user_id', me),
    supabase.from('stories').select('id, author_id, storage_path, created_at, story_views(viewer_id)').gt('expires_at', new Date().toISOString()),
    supabase.from('highlights').select('id, owner_id, title, storage_path, created_at').order('created_at'),
    supabase.from('conversation_members').select('conversation_id, user_id, cleared_at'),
    supabase.from('messages').select('id, conversation_id, sender_id, body, created_at').is('deleted_at', null).order('created_at', { ascending: false }).limit(500),
    supabase.from('message_hidden').select('message_id').eq('user_id', me),
    supabase.from('notifications').select('id, recipient_id, actor_id, type, entity_id, body, read_at, created_at').order('created_at', { ascending: false }).limit(100),
  ])
  const profiles = must<Row[]>(pr), follows = must<Row[]>(fo), posts = must<Row[]>(po), saved = must<Row[]>(sa)
  const stories = must<Row[]>(st), highlights = must<Row[]>(hi), members = must<Row[]>(cm)
  const messages = must<Row[]>(ms), hidden = must<Row[]>(hd), notifs = must<Row[]>(no)

  const postUrl = await signAll('posts', [...posts.flatMap(p => (p.post_media ?? []).map((m: Row) => m.storage_path)), ...highlights.map(h => h.storage_path)])
  const storyUrl = await signAll('stories', stories.map(s => s.storage_path))
  if (g !== gen) return // a newer refresh started; drop this one

  const users: User[] = profiles.map(p => ({
    id: p.user_id, username: p.username, name: p.display_name || p.username, bio: p.bio ?? '', welcomed: true,
    avatar: p.avatar_path ? avatarUrl(p.avatar_path) : undefined,
    follows: follows.filter(f => f.follower_id === p.user_id).map(f => f.followed_id),
    highlights: highlights.filter(h => h.owner_id === p.user_id).map(h => ({ id: h.id, title: h.title, img: postUrl(h.storage_path) })),
  }))

  const savedSet = new Set(saved.map(s => s.post_id))
  const realPosts: Post[] = posts.map(p => ({
    id: p.id, by: p.author_id, cap: p.caption, loc: p.location || '', t: Date.parse(p.created_at),
    imgs: [...(p.post_media ?? [])].sort((a: Row, b: Row) => a.sort_order - b.sort_order).map((m: Row) => postUrl(m.storage_path)),
    likes: (p.likes ?? []).map((l: Row) => l.user_id),
    saved: savedSet.has(p.id) ? [me] : [],
    comments: [...(p.comments ?? [])].sort((a: Row, b: Row) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .map((c: Row) => ({ id: c.id, by: c.author_id, body: c.body, t: Date.parse(c.created_at) })),
  }))

  convByPeer.clear()
  const clearedAt = new Map<string, number>(), peerOf = new Map<string, string>()
  for (const m of members) {
    if (m.user_id === me) { if (m.cleared_at) clearedAt.set(m.conversation_id, Date.parse(m.cleared_at)) }
    else { peerOf.set(m.conversation_id, m.user_id); convByPeer.set(m.user_id, m.conversation_id) }
  }
  const hiddenSet = new Set(hidden.map(h => h.message_id))
  const realMsgs: Msg[] = []
  for (const m of [...messages].reverse()) {
    const peer = peerOf.get(m.conversation_id), t = Date.parse(m.created_at)
    if (!peer || hiddenSet.has(m.id) || t <= (clearedAt.get(m.conversation_id) ?? 0)) continue
    realMsgs.push({ id: m.id, from: m.sender_id, to: m.sender_id === me ? peer : me, body: m.body, t })
  }

  const notes: Notif[] = notifs.filter(n => n.type === 'like' || n.type === 'comment' || n.type === 'follow')
    .map(n => ({ id: n.id, type: n.type, by: n.actor_id, to: n.recipient_id, post: n.type === 'follow' ? undefined : n.entity_id ?? undefined, body: n.body ?? undefined, t: Date.parse(n.created_at), read: !!n.read_at }))

  setDB({
    me, users, notifs: notes,
    posts: [...db.posts.filter(p => pending.has(p.id)), ...realPosts],
    msgs: [...realMsgs, ...db.msgs.filter(m => pending.has(m.id))],
    stories: stories.map(s => ({ id: s.id, by: s.author_id, img: storyUrl(s.storage_path), t: Date.parse(s.created_at), seen: (s.story_views ?? []).map((v: Row) => v.viewer_id) })),
  })
  listen(me)
}

let timer: ReturnType<typeof setTimeout> | undefined
const soon = (ms = 150) => { clearTimeout(timer); timer = setTimeout(() => { refresh().catch(console.error) }, ms) }

// ---------- Live updates (new messages and notifications appear by themselves) ----------
let channel: RealtimeChannel | null = null, channelFor: string | null = null
function listen(me: string) {
  if (channelFor === me) return
  stopListening()
  channelFor = me
  channel = supabase.channel(`connect-live-${me}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, () => soon())
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${me}` }, () => soon())
    .subscribe()
}
function stopListening() { if (channel) supabase.removeChannel(channel); channel = null; channelFor = null }

function boot() {
  if (typeof window === 'undefined') return
  refresh().catch(console.error).finally(() => { booted = true; emit() })
  supabase.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT') { stopListening(); setDB(empty) } })
  // pick up other people's new posts when you come back to the tab, and every 30 seconds
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') soon(0) })
  setInterval(() => { if (document.visibilityState === 'visible' && db.me) soon(0) }, 30e3)
}
let started = false
function subscribe(cb: () => void) {
  subs.add(cb)
  if (!started) { started = true; boot() }
  return () => { subs.delete(cb) }
}
export const useDB = () => useSyncExternalStore(subscribe, () => db, () => empty)
export const useHydrated = () => useSyncExternalStore(subscribe, () => booted, () => false)

export const likeCount = (p: Post) => p.likes.length

// ---------- Helpers for actions ----------
async function guard(fn: () => Promise<void>) {
  try { await fn() }
  catch (e) { console.error(e); alert((e as Error).message || 'Something went wrong. Please try again.') }
  finally { soon() }
}
const ok = async (p: PromiseLike<{ error: { message: string } | null }>) => { const { error } = await p; if (error) throw new Error(error.message) }
async function upload(bucket: 'avatars' | 'posts' | 'stories', dataUrl: string) {
  const blob = await (await fetch(dataUrl)).blob()
  const path = `${db.me}/${crypto.randomUUID()}.jpg` // first folder must be your own user id
  const { error } = await supabase.storage.from(bucket).upload(path, blob, { contentType: 'image/jpeg' })
  if (error) throw new Error(error.message)
  return { path, size: blob.size }
}

export const actions = {
  async signup(email: string, username: string, name: string, password: string) {
    const u = username.trim().toLowerCase(), e = email.trim().toLowerCase()
    if (!/^[a-z0-9_.]{3,30}$/.test(u)) throw new Error('Username: 3–30 letters, numbers, _ or .')
    if (!/^\S+@\S+\.\S+$/.test(e)) throw new Error('Enter a valid email address')
    if (password.length < 8) throw new Error('Password needs at least 8 characters')
    const free = await supabase.rpc('username_available', { u })
    if (free.error) throw new Error(free.error.message)
    if (!free.data) throw new Error('That username is taken')
    const { data, error } = await supabase.auth.signUp({ email: e, password, options: { data: { username: u, display_name: name.trim().slice(0, 60) || u } } })
    if (error) throw new Error(error.message.includes('Database error') ? 'That username is taken' : error.message)
    if (!data.session) throw new Error('Almost done! Check your email to confirm your account, then log in.')
    await refresh()
  },
  async login(email: string, password: string) {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password })
    if (error) throw new Error(error.message.toLowerCase().includes('confirm') ? 'Please confirm your email first (check your inbox).' : 'Wrong email or password')
    await refresh()
  },
  async logout() { await supabase.auth.signOut(); stopListening(); setDB(empty) },

  post(cap: string, imgs: string[], loc = '') {
    const tmp = 'tmp_' + uid(), me = db.me!
    pending.add(tmp)
    edit(d => { d.posts.unshift({ id: tmp, by: me, cap, imgs, t: Date.now(), likes: [], loc: loc.trim(), comments: [] }) })
    return guard(async () => {
      try {
        const up: { path: string; size: number }[] = []
        for (const img of imgs) up.push(await upload('posts', img))
        const { data, error } = await supabase.from('posts').insert({ author_id: me, caption: cap.slice(0, 2000), location: loc.trim().slice(0, 100) }).select('id').single()
        if (error) throw new Error(error.message)
        if (up.length) await ok(supabase.from('post_media').insert(up.map((u, i) => ({ post_id: data.id, owner_id: me, storage_path: u.path, mime_type: 'image/jpeg', byte_size: u.size, sort_order: i }))))
      } finally { pending.delete(tmp) }
    })
  },
  delPost(id: string) {
    if (isTmp(id)) return
    edit(d => { d.posts = d.posts.filter(p => !(p.id === id && p.by === d.me)) })
    return guard(async () => {
      const media = must<Row[]>(await supabase.from('post_media').select('storage_path').eq('post_id', id))
      await ok(supabase.from('posts').delete().eq('id', id))
      if (media.length) await supabase.storage.from('posts').remove(media.map(m => m.storage_path))
    })
  },
  like(id: string) {
    if (isTmp(id)) return
    const me = db.me!, liked = db.posts.find(p => p.id === id)?.likes.includes(me)
    edit(d => { const p = d.posts.find(x => x.id === id); if (p) p.likes = liked ? p.likes.filter(x => x !== me) : [...p.likes, me] })
    return guard(() => ok(liked ? supabase.from('likes').delete().match({ user_id: me, post_id: id }) : supabase.from('likes').insert({ user_id: me, post_id: id })))
  },
  follow(id: string) {
    const me = db.me!, was = db.users.find(u => u.id === me)?.follows.includes(id)
    edit(d => { const m = d.users.find(u => u.id === me); if (m) m.follows = was ? m.follows.filter(x => x !== id) : [...m.follows, id] })
    return guard(() => ok(was ? supabase.from('follows').delete().match({ follower_id: me, followed_id: id }) : supabase.from('follows').insert({ follower_id: me, followed_id: id })))
  },
  welcome() {}, // no demo people any more
  readNotifs() {
    const me = db.me
    if (!me || !db.notifs.some(n => !n.read)) return
    edit(d => { d.notifs.forEach(n => { n.read = true }) })
    return guard(() => ok(supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('recipient_id', me).is('read_at', null)))
  },
  bio(bio: string) {
    const me = db.me!
    edit(d => { const u = d.users.find(x => x.id === me); if (u) u.bio = bio.slice(0, 160) })
    return guard(() => ok(supabase.from('profiles').update({ bio: bio.slice(0, 160) }).eq('user_id', me)))
  },
  profile(name: string, bio: string) {
    const me = db.me!
    edit(d => { const u = d.users.find(x => x.id === me); if (u) { u.name = name.slice(0, 60); u.bio = bio.slice(0, 160) } })
    return guard(() => ok(supabase.from('profiles').update({ display_name: name.slice(0, 60), bio: bio.slice(0, 160) }).eq('user_id', me)))
  },
  comment(id: string, body: string) {
    if (isTmp(id)) return
    const me = db.me!, text = body.slice(0, 500)
    edit(d => { const p = d.posts.find(x => x.id === id); if (p) (p.comments ??= []).push({ id: 'tmp_' + uid(), by: me, body: text, t: Date.now() }) })
    return guard(() => ok(supabase.from('comments').insert({ post_id: id, author_id: me, body: text })))
  },
  share(id: string) { void id }, // the share button just copies the link
  // Profile picture: pass a data URL to set it, or '' to remove it
  avatar(img: string) {
    const me = db.me!
    edit(d => { const u = d.users.find(x => x.id === me); if (u) u.avatar = img || undefined })
    return guard(async () => {
      const path = img ? (await upload('avatars', img)).path : null
      await ok(supabase.from('profiles').update({ avatar_path: path }).eq('user_id', me))
    })
  },
  // Profile highlights (the round "New" circles on a profile)
  highlight(title: string, img: string) {
    const me = db.me!, t = title.trim().slice(0, 15) || 'Highlights'
    edit(d => { const u = d.users.find(x => x.id === me); if (u) (u.highlights ??= []).push({ id: 'tmp_' + uid(), title: t, img }) })
    return guard(async () => {
      const { path } = await upload('posts', img)
      await ok(supabase.from('highlights').insert({ owner_id: me, title: t, storage_path: path }))
    })
  },
  delHighlight(id: string) {
    if (isTmp(id)) return
    const me = db.me!
    edit(d => { const u = d.users.find(x => x.id === me); if (u) u.highlights = (u.highlights ?? []).filter(h => h.id !== id) })
    return guard(() => ok(supabase.from('highlights').delete().eq('id', id)))
  },
  async deleteAccount() {
    const { error } = await supabase.rpc('delete_my_account')
    if (error) { alert(error.message); return }
    await supabase.auth.signOut(); stopListening(); setDB(empty)
  },
  save(id: string) {
    if (isTmp(id)) return
    const me = db.me!, was = db.posts.find(p => p.id === id)?.saved?.includes(me)
    edit(d => { const p = d.posts.find(x => x.id === id); if (p) p.saved = was ? [] : [me] })
    return guard(() => ok(was ? supabase.from('saved_posts').delete().match({ user_id: me, post_id: id }) : supabase.from('saved_posts').insert({ user_id: me, post_id: id })))
  },
  story(img: string) {
    const me = db.me!
    edit(d => { d.stories.push({ id: 'tmp_' + uid(), by: me, img, t: Date.now(), seen: [] }) })
    return guard(async () => {
      const { path } = await upload('stories', img)
      await ok(supabase.from('stories').insert({ author_id: me, storage_path: path }))
    })
  },
  seen(by: string) {
    const me = db.me!
    if (by === me) return
    const ids = db.stories.filter(s => s.by === by && !isTmp(s.id) && !s.seen.includes(me)).map(s => s.id)
    if (!ids.length) return
    edit(d => { d.stories.forEach(s => { if (ids.includes(s.id)) s.seen.push(me) }) })
    return guard(() => ok(supabase.from('story_views').upsert(ids.map(story_id => ({ story_id, viewer_id: me })), { onConflict: 'story_id,viewer_id', ignoreDuplicates: true })))
  },
  // Delete one message: my own message is removed for everyone, a received one is hidden only for me.
  delMsg(id: string) {
    const me = db.me!, m = db.msgs.find(x => x.id === id)
    if (!m || isTmp(id)) return
    edit(d => { d.msgs = d.msgs.filter(x => x.id !== id) })
    return guard(() => ok(m.from === me
      ? supabase.from('messages').update({ deleted_at: new Date().toISOString() }).eq('id', id)
      : supabase.from('message_hidden').insert({ user_id: me, message_id: id })))
  },
  // Delete a whole chat: hides every message of that chat for me only.
  delChat(peer: string) {
    const me = db.me!, cid = convByPeer.get(peer)
    edit(d => { d.msgs = d.msgs.filter(m => !((m.from === me && m.to === peer) || (m.from === peer && m.to === me))) })
    if (!cid) return
    return guard(() => ok(supabase.from('conversation_members').update({ cleared_at: new Date().toISOString() }).match({ conversation_id: cid, user_id: me })))
  },
  send(to: string, body: string) {
    const me = db.me!, tmp = 'tmp_' + uid(), text = body.slice(0, 2000)
    pending.add(tmp)
    edit(d => { d.msgs.push({ id: tmp, from: me, to, body: text, t: Date.now() }) })
    return guard(async () => {
      try {
        let cid = convByPeer.get(to)
        if (!cid) {
          const r = await supabase.rpc('start_conversation', { other_id: to })
          if (r.error) throw new Error(r.error.message)
          cid = r.data as string; convByPeer.set(to, cid)
        }
        await ok(supabase.from('messages').insert({ conversation_id: cid, sender_id: me, body: text }))
      } finally { pending.delete(tmp) }
    })
  },
}

export const activeStories = (d: DB) => d.stories.filter(s => Date.now() - s.t < 864e5)
export const ago = (t: number) => {
  const m = (Date.now() - t) / 6e4
  return m < 1 ? 'just now' : m < 60 ? `${Math.floor(m)}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`
}
const shrink = (file: File) => new Promise<string>(res => {
  const r = new FileReader()
  r.onload = () => {
    const i = new Image()
    i.onload = () => {
      const k = Math.min(1, 900 / Math.max(i.width, i.height)), c = document.createElement('canvas')
      c.width = i.width * k; c.height = i.height * k
      c.getContext('2d')!.drawImage(i, 0, 0, c.width, c.height)
      res(c.toDataURL('image/jpeg', 0.75))
    }
    i.src = r.result as string
  }
  r.readAsDataURL(file)
})
export const pick = (multi: boolean) => new Promise<string[]>(res => {
  const f = document.createElement('input')
  f.type = 'file'; f.accept = 'image/jpeg,image/png,image/webp'; f.multiple = multi
  f.onchange = async () => res(await Promise.all([...f.files!].filter(x => x.size < 8e6).slice(0, 4).map(shrink)))
  f.click()
})

// Profile picture picker: centre-crops to a square and shrinks to 320px before upload.
export const pickAvatar = () => new Promise<string | null>(res => {
  const f = document.createElement('input')
  f.type = 'file'; f.accept = 'image/jpeg,image/png,image/webp'
  f.oncancel = () => res(null)
  f.onchange = () => {
    const file = f.files?.[0]
    if (!file || file.size > 8e6) return res(null)
    const r = new FileReader()
    r.onload = () => {
      const i = new Image()
      i.onload = () => {
        const side = Math.min(i.width, i.height), out = Math.min(320, side)
        const c = document.createElement('canvas')
        c.width = c.height = out
        c.getContext('2d')!.drawImage(i, (i.width - side) / 2, (i.height - side) / 2, side, side, 0, 0, out, out)
        res(c.toDataURL('image/jpeg', 0.85))
      }
      i.onerror = () => res(null)
      i.src = r.result as string
    }
    r.readAsDataURL(file)
  }
  f.click()
})