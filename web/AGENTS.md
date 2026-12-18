# web

## Overview

Create React App web dashboard with Clerk authentication, task management, Leaflet maps, and analytics.

## Key files

| File | Owns |
|---|---|
| `src/App.jsx` | Clerk auth wrapper, axios bearer interceptor, router |
| `src/components/TaskManager.jsx` | Task CRUD and category prediction |
| `src/components/TaskDetail.jsx` | Store scan, route preview, and completion feedback |
| `src/components/Dashboard.jsx` | Quick-add, task scan, and smart bundle view |

## Conventions

- All ML calls go through the Express gateway (`/api/predict`, `/api/feedback`), never directly to port 5001.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
