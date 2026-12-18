# ml

## Overview

FastAPI NLP microservice serving task category predictions, regex urgency scoring, and feedback collection CSV appending.

## Key files

| File | Owns |
|---|---|
| `app.py` | FastAPI endpoints (`/health`, `/predict`, `/urgency`, `/feedback`) |
| `preprocessing.py` | Text normalization, NLTK stopwords, and WordNet lemmatization |
| `train.py` | Offline TF-IDF + LogisticRegression training script |
| `similarity.py` | Cosine similarity prototype fallback |
| `config.py` | Paths, model hyperparameters, and server config |

## Conventions

- Training is manual and offline (`python train.py`); `/feedback` must never auto-train.
- Models (`ml/models/*.pkl`) are never committed to git.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
