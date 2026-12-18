import json
import os
import sys
from pathlib import Path
from unittest.mock import patch

import joblib
import pytest
from fastapi.testclient import TestClient
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

ML_DIR = Path(__file__).resolve().parent.parent
if str(ML_DIR) not in sys.path:
    sys.path.insert(0, str(ML_DIR))

import app as ml_app  # noqa: E402
import preprocessing  # noqa: E402


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setenv("ML_INTERNAL_KEY", "test-ml-secret-key")
    return TestClient(ml_app.app)


def test_health_open_without_key(client):
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert set(body.keys()) == {"status", "model_loaded"}


@pytest.mark.parametrize("path,payload", [
    ("/predict", {"text": "buy milk"}),
    ("/urgency", {"text": "buy milk"}),
    ("/feedback", {"text": "buy milk", "chosen_category": "grocery", "rating": 5}),
])
def test_endpoints_require_internal_key(client, monkeypatch, path, payload):
    res_missing = client.post(path, json=payload)
    assert res_missing.status_code == 401

    res_wrong = client.post(path, json=payload, headers={"X-Internal-Key": "wrong-key"})
    assert res_wrong.status_code == 401

    monkeypatch.delenv("ML_INTERNAL_KEY", raising=False)
    res_unset = client.post(path, json=payload, headers={"X-Internal-Key": "test-ml-secret-key"})
    assert res_unset.status_code == 401


def test_pydantic_validation_constraints(client):
    headers = {"X-Internal-Key": "test-ml-secret-key"}

    assert client.post("/predict", json={"text": ""}, headers=headers).status_code == 422
    assert client.post("/predict", json={"text": "   "}, headers=headers).status_code == 422
    assert client.post("/predict", json={"text": "a" * 201}, headers=headers).status_code == 422

    assert client.post("/urgency", json={"text": "x" * 201}, headers=headers).status_code == 422

    assert client.post(
        "/feedback",
        json={"text": "buy milk", "chosen_category": "invalid_cat", "rating": 5},
        headers=headers,
    ).status_code == 422

    assert client.post(
        "/feedback",
        json={"text": "buy milk", "chosen_category": "grocery", "rating": 0},
        headers=headers,
    ).status_code == 422

    assert client.post(
        "/feedback",
        json={"text": "buy milk", "chosen_category": "grocery", "rating": 6},
        headers=headers,
    ).status_code == 422


def test_urgency_and_feedback_with_valid_key(client, tmp_path, monkeypatch):
    headers = {"X-Internal-Key": "test-ml-secret-key"}

    urgency_res = client.post("/urgency", json={"text": "pick up inhaler urgently"}, headers=headers)
    assert urgency_res.status_code == 200
    assert urgency_res.json()["urgency_score"] > 0

    fb_csv = tmp_path / "feedback_data.csv"
    monkeypatch.setattr(ml_app, "FEEDBACK_DATA_PATH", str(fb_csv))
    fb_res = client.post(
        "/feedback",
        json={
            "text": "buy organic milk",
            "chosen_category": "grocery",
            "chosen_store": "D-Mart",
            "rating": 5,
            "task_id": "12",
        },
        headers=headers,
    )
    assert fb_res.status_code == 200
    assert fb_res.json()["status"] == "success"
    assert fb_csv.exists()


def test_preprocessing_fails_loudly_in_production_without_nltk(monkeypatch):
    monkeypatch.setenv("GEOMIND_ENV", "production")
    monkeypatch.delenv("GEOMIND_ALLOW_FALLBACK", raising=False)

    with patch.object(preprocessing, "_resource_available", return_value=False):
        with pytest.raises(RuntimeError, match="Required NLTK corpora"):
            preprocessing._initialize_pipeline()

    monkeypatch.setenv("GEOMIND_ALLOW_FALLBACK", "1")
    with patch.object(preprocessing, "_resource_available", return_value=False):
        has_sw, has_wn, _, _ = preprocessing._initialize_pipeline()
        assert has_sw is False
        assert has_wn is False


def test_model_loading_rejects_mismatched_preprocessing_fingerprint(tmp_path, monkeypatch):
    vec = TfidfVectorizer()
    X = vec.fit_transform(["buy milk", "pick up medicine", "new shirt", "call bank"])
    clf = LogisticRegression().fit(X, ["grocery", "pharmacy", "clothing", "general"])
    protos = {"grocery": X[:1]}

    clf_path = tmp_path / "classifier.pkl"
    vec_path = tmp_path / "vectorizer.pkl"
    proto_path = tmp_path / "prototypes.pkl"
    meta_path = tmp_path / "model_meta.json"

    joblib.dump(clf, clf_path)
    joblib.dump(vec, vec_path)
    joblib.dump(protos, proto_path)

    monkeypatch.setattr(ml_app, "CLASSIFIER_PATH", str(clf_path))
    monkeypatch.setattr(ml_app, "VECTORIZER_PATH", str(vec_path))
    monkeypatch.setattr(ml_app, "PROTOTYPE_PATH", str(proto_path))
    monkeypatch.setattr(ml_app, "MODEL_META_PATH", str(meta_path))

    # Missing model_meta.json -> refuse to load
    ml_app.load_models()
    assert ml_app.MODELS_LOADED is False

    # Mismatched fingerprint -> refuse to load
    meta_path.write_text(json.dumps({"preprocessing_fingerprint": "stale-fingerprint"}), encoding="utf-8")
    ml_app.load_models()
    assert ml_app.MODELS_LOADED is False

    # Matching fingerprint -> loads cleanly
    meta_path.write_text(
        json.dumps({"preprocessing_fingerprint": preprocessing.get_preprocessing_fingerprint()}),
        encoding="utf-8",
    )
    ml_app.load_models()
    assert ml_app.MODELS_LOADED is True
