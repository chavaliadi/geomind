import json
import logging
import os
import re
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal, Optional

import joblib
import pandas as pd
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field, field_validator

from config import (
    API_HOST,
    API_PORT,
    CLASSIFIER_PATH,
    CONFIDENCE_THRESHOLD,
    FEEDBACK_DATA_PATH,
    MODEL_META_PATH,
    PROTOTYPE_PATH,
    VECTORIZER_PATH,
)
from preprocessing import clean_text, get_preprocessing_fingerprint
from similarity import predict_with_similarity

# ─── Logging Setup ───────────────────────────────────────────────────────────
logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

# ─── Global Variables ────────────────────────────────────────────────────────
classifier = None
vectorizer = None
prototypes = None
MODELS_LOADED = False


def load_models():
    """Load trained artifacts only if preprocessing fingerprint matches."""
    global classifier, vectorizer, prototypes, MODELS_LOADED
    try:
        if not os.path.isfile(MODEL_META_PATH):
            raise RuntimeError(f"Missing preprocessing metadata at {MODEL_META_PATH}")
        with open(MODEL_META_PATH, "r", encoding="utf-8") as f:
            meta = json.load(f)
        expected_fp = get_preprocessing_fingerprint()
        if meta.get("preprocessing_fingerprint") != expected_fp:
            raise RuntimeError(
                "Preprocessing fingerprint mismatch between trained models and serving runtime"
            )

        classifier = joblib.load(CLASSIFIER_PATH)
        vectorizer = joblib.load(VECTORIZER_PATH)
        prototypes = joblib.load(PROTOTYPE_PATH)
        MODELS_LOADED = True
        logger.info("ML models loaded successfully.")
    except Exception as e:
        classifier = None
        vectorizer = None
        prototypes = None
        MODELS_LOADED = False
        logger.error("Failed to load ML models: %s", e)


# ─── Lifespan Context Manager ────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    load_models()
    yield
    logger.info("Shutting down ML Service.")


# ─── App Initialization ──────────────────────────────────────────────────────
app = FastAPI(title="Geomind ML Service", version="1.0.0", lifespan=lifespan)


# ─── Internal Key Auth ───────────────────────────────────────────────────────
def verify_internal_key(
    x_internal_key: Optional[str] = Header(default=None, alias="X-Internal-Key"),
):
    expected_key = os.getenv("ML_INTERNAL_KEY", "")
    if not expected_key or not x_internal_key or not secrets.compare_digest(x_internal_key, expected_key):
        raise HTTPException(status_code=401, detail="Unauthorized")


# ─── Pydantic Models ─────────────────────────────────────────────────────────
CategoryLiteral = Literal["grocery", "pharmacy", "clothing", "general"]


class _TextPayload(BaseModel):
    text: str = Field(..., min_length=1, max_length=200)

    @field_validator("text")
    @classmethod
    def strip_and_require_non_empty(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("text must not be empty or whitespace")
        if len(cleaned) > 200:
            raise ValueError("text must be at most 200 characters")
        return cleaned


class PredictRequest(_TextPayload):
    pass


class UrgencyRequest(_TextPayload):
    created_at: Optional[str] = Field(default=None, max_length=64)


class FeedbackRequest(_TextPayload):
    task_id: Optional[str] = Field(default=None, max_length=64)
    chosen_category: Optional[CategoryLiteral] = None
    chosen_store: Optional[str] = Field(default=None, max_length=200)
    rating: Optional[int] = Field(default=None, ge=1, le=5)
    predicted: Optional[CategoryLiteral] = None
    corrected: Optional[CategoryLiteral] = None


# ─── Urgency Engine ───────────────────────────────────────────────────────────
_URGENCY_TIERS = [
    (0.45, re.compile(
        r'\b(?:emergency|911|critical|life.?threatening|asap|immediately|right.?now'
        r'|expir(?:e|ing|ed)|prescription|overdose)\b', re.I
    )),
    (0.30, re.compile(
        r'\b(?:urgent|urgently|deadline|tonight|today|running.?out|last.?one'
        r'|medicine|medication|inhaler|insulin|tablets?|pills?|exam|test|due)\b', re.I
    )),
    (0.15, re.compile(
        r"\b(?:soon|this.?week|before|remember|don't.?forget|important|need.?to"
        r'|charger|battery|low|finish|complete)\b', re.I
    )),
]


def compute_urgency(text: str, created_at_str: Optional[str] = None) -> dict:
    """Compute a 0.0–1.0 urgency score with a human-readable reason."""
    score = 0.0
    reasons = []

    for contribution, pattern in _URGENCY_TIERS:
        matches = pattern.findall(text)
        if matches:
            score += contribution
            reasons.append(matches[0].lower())

    if created_at_str:
        try:
            created = datetime.fromisoformat(created_at_str.replace("Z", "+00:00"))
            age_days = (datetime.now(timezone.utc) - created).days
            if age_days >= 7:
                score += 0.20
                reasons.append(f"{age_days}d old")
            elif age_days >= 3:
                score += 0.10
                reasons.append(f"{age_days}d old")
        except Exception:
            pass

    score = round(min(score, 1.0), 3)
    reason = ", ".join(reasons) if reasons else "no urgency signals detected"
    return {"urgency_score": score, "urgency_reason": reason}


# ─── Endpoints ───────────────────────────────────────────────────────────────
@app.get("/health")
def health_check():
    return {
        "status": "ok" if MODELS_LOADED else "degraded",
        "model_loaded": MODELS_LOADED,
    }


@app.post("/urgency", dependencies=[Depends(verify_internal_key)])
def urgency(request: UrgencyRequest):
    """Score how urgent a task is. Returns urgency_score (0.0–1.0) + urgency_reason."""
    result = compute_urgency(request.text, request.created_at)
    logger.info("Urgency scored (score=%.3f)", result["urgency_score"])
    return result


@app.post("/predict", dependencies=[Depends(verify_internal_key)])
def predict(request: PredictRequest):
    if not MODELS_LOADED:
        raise HTTPException(status_code=503, detail="ML Models are not currently loaded.")

    cleaned = clean_text(request.text)
    if not cleaned:
        return {"category": "general", "confidence": 0.0, "used_fallback": True}

    X_vec = vectorizer.transform([cleaned])
    probs = classifier.predict_proba(X_vec)[0]
    max_prob = max(probs)

    predicted_idx = probs.argmax()
    predicted_category = classifier.classes_[predicted_idx]
    used_fallback = False

    if max_prob < CONFIDENCE_THRESHOLD:
        predicted_category, sim_score = predict_with_similarity(request.text, vectorizer, prototypes)
        used_fallback = True
        max_prob = sim_score

    logger.info(
        "Predicted category=%s conf=%.3f fallback=%s",
        predicted_category,
        max_prob,
        used_fallback,
    )

    return {
        "category": predicted_category,
        "confidence": float(max_prob),
        "used_fallback": used_fallback,
    }


@app.post("/feedback", dependencies=[Depends(verify_internal_key)])
def feedback(request: FeedbackRequest):
    try:
        file_exists = os.path.isfile(FEEDBACK_DATA_PATH)
        predicted = request.predicted or request.chosen_category or "unknown"
        corrected = request.corrected or request.chosen_category or "unknown"

        row = {
            "text": request.text,
            "predicted": predicted,
            "corrected": corrected,
            "task_id": request.task_id or "",
            "chosen_store": request.chosen_store or "",
            "rating": request.rating if request.rating is not None else "",
        }

        df = pd.DataFrame([row], columns=["text", "predicted", "corrected", "task_id", "chosen_store", "rating"])
        df.to_csv(FEEDBACK_DATA_PATH, mode="a", header=not file_exists, index=False)

        logger.info("Feedback recorded (category=%s, rating=%s)", corrected, request.rating)
        return {"status": "success", "message": "Feedback recorded."}
    except Exception as e:
        logger.error("Failed to save feedback: %s", e)
        raise HTTPException(status_code=500, detail="Could not save feedback.")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host=API_HOST, port=API_PORT)
