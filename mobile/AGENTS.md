# mobile

## Overview

Expo 54 + expo-router mobile app supporting authenticated mobile users and guest sessions.

## Key files

| File | Owns |
|---|---|
| `app/_layout.tsx` | Root navigation tabs and AuthContext using SecureStore |
| `app/sign-in.tsx` | Mobile login and registration screen |
| `services/api.ts` | Gateway REST client, token headers, and guest token lifecycle |

## Conventions

- Store JWTs, user metadata, and guest tokens in `expo-secure-store`, never `AsyncStorage`.
- All ML calls go through the Express gateway (`/api/predict`, `/api/feedback`).

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
