# Connect

**Share • Explore • Belong**

Connect is a social networking web app where people can create an account, share photos, post 24-hour stories, find others by username, follow them and send direct messages. It has a dark purple interface that works on desktop and mobile.

> **Status:** frontend prototype. This repository contains the complete user interface. Data is stored in the browser (`localStorage`) so the app works without a server. A backend (Express + PostgreSQL) is planned. See the [Roadmap](#roadmap).

---

## Features

| Area | What you can do |
|---|---|
| **Accounts** | Sign up with a unique username, log in, log out |
| **Feed** | Post text and up to 4 photos, like and delete your posts |
| **Stories** | Add a photo story that disappears after 24 hours, see who viewed yours |
| **Discovery** | Search people by username and follow or unfollow them |
| **Profiles** | Public profile pages with posts, follower counts and an editable bio |
| **Messaging** | One-to-one conversations with message history |
| **Responsive** | Sidebar on desktop, bottom navigation on phones |

The demo includes four sample accounts (`ananya_s`, `rohanm`, `diyaverma`, `sahil_c`) that reply automatically, so chat can be tried alone.

## Tech stack

| Layer | Technology |
|---|---|
| Framework | [Next.js](https://nextjs.org) (App Router) |
| Language | [TypeScript](https://www.typescriptlang.org) |
| Styling | [Tailwind CSS](https://tailwindcss.com) v4 |
| Icons | [Lucide React](https://lucide.dev) |
| Font | Plus Jakarta Sans (via `next/font`) |

## Getting started

### Requirements

- [Node.js](https://nodejs.org) LTS (v20 or newer)
- npm (installed with Node.js)

### Installation

```bash
git clone https://github.com/sahinhaque07/Connect.git
cd Connect
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

If you cloned into a folder that contains `connect-web`, run `cd connect-web` before `npm install`.

> **Windows PowerShell:** if you see "running scripts is disabled", run `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` once, then open a new terminal.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the development server |
| `npm run build` | Create a production build |
| `npm start` | Run the production build |
| `npm run lint` | Check the code with ESLint |

## Project structure

```
src/
├── app/
│   ├── layout.tsx             Root layout, font and app shell
│   ├── globals.css            Tailwind import and colour theme
│   ├── page.tsx               Home: stories, post box, feed
│   ├── explore/page.tsx       Search people by username
│   ├── messages/page.tsx      Conversations and chat
│   └── u/[username]/page.tsx  Public profile page
├── components/
│   ├── Shell.tsx              Sidebar, search bar, suggestions, mobile nav
│   ├── AuthForm.tsx           Log in and sign up
│   ├── Feed.tsx               Stories, post composer, post card
│   └── ui.tsx                 Shared styles and Avatar
└── lib/
    └── store.ts               Data layer (browser storage for now)
```

## How data works today

All data lives in `connect-web/src/lib/store.ts`, which saves to the browser's `localStorage`. Every screen reads and writes through that one file. When the backend is ready, only `store.ts` needs to change: its functions will call the API instead of browser storage, and the screens stay the same.

### Limitations of the prototype

- Data exists only in your own browser. It is not shared between users or devices, and clearing site data erases it.
- Photos are resized and stored as text in `localStorage`, which has a small size limit (about 5 MB).
- Login is a stand-in with no real security. **Do not use it with real users or real passwords.**
- Stories hide after 24 hours, but nothing is deleted from storage.

## Roadmap

- [x] Complete frontend with Next.js, TypeScript, Tailwind CSS and Lucide
- [ ] Backend API: Node.js, Express and PostgreSQL (`pg`)
- [ ] Real authentication: bcrypt password hashing, JWT sessions
- [ ] Photo and story storage with Supabase Storage
- [ ] Live chat with Socket.IO
- [ ] Email verification and password reset
- [ ] Comments and notifications
- [ ] Block, report and admin moderation tools
- [ ] Deployment and automated tests

## Contributing

This is a learning project. Suggestions and bug reports are welcome through GitHub Issues.

1. Fork the repository
2. Create a branch: `git checkout -b feature/your-feature`
3. Commit your changes: `git commit -m "Add your feature"`
4. Push the branch and open a pull request

## License

No license has been chosen yet. Until one is added, all rights are reserved by the author.